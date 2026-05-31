import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuthContext } from '@/contexts/AuthContext'
import { useOutlet } from '@/contexts/OutletContext'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import type { Shift } from '@/types/database'

interface ShiftWithEmployee extends Shift {
  employees?: { nama: string }
}

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function ShiftsPage() {
  const { profile } = useAuthContext()
  const { outletId, isSuperAdmin, loading: outletLoading } = useOutlet()
  const [shifts, setShifts] = useState<ShiftWithEmployee[]>([])
  const [loading, setLoading] = useState(true)
  const [openModal, setOpenModal] = useState(false)
  const [closeModal, setCloseModal] = useState<Shift | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const [openCash, setOpenCash] = useState('')
  const [closeCash, setCloseCash] = useState('')
  const [myTodayShift, setMyTodayShift] = useState<Shift | null>(null)
  const [reopeningId, setReopeningId] = useState<string | null>(null)
  const today = localDateStr()

  const canManageOthers =
    profile?.role === 'super_admin' || profile?.role === 'manager'

  const fetchShifts = useCallback(async () => {
    if (!outletId) return
    const { data } = await supabase
      .from('shifts')
      .select('*, employees(nama)')
      .eq('outlet_id', outletId)
      .order('date', { ascending: false })
      .limit(50)
    setShifts((data as ShiftWithEmployee[]) ?? [])
    setLoading(false)
  }, [outletId])

  const fetchMyTodayShift = useCallback(async () => {
    if (!profile?.employee_id) {
      setMyTodayShift(null)
      return
    }
    const { data } = await supabase
      .from('shifts')
      .select('*')
      .eq('employee_id', profile.employee_id)
      .eq('date', today)
      .maybeSingle()
    setMyTodayShift(data as Shift | null)
  }, [profile?.employee_id, today])

  useEffect(() => {
    if (!outletId) {
      setLoading(false)
      return
    }
    setLoading(true)
    void Promise.all([fetchShifts(), fetchMyTodayShift()])
  }, [outletId, fetchShifts, fetchMyTodayShift])

  async function reopenShift(shift: Shift, newOpenCash?: number) {
    setReopeningId(shift.id)
    const payload: Partial<Shift> = {
      status: 'open',
      close_cash: null,
      expected_cash: null,
      discrepancy: null,
      closed_at: null,
    }
    if (newOpenCash !== undefined && !Number.isNaN(newOpenCash)) {
      payload.open_cash = newOpenCash
    }
    const { error } = await supabase.from('shifts').update(payload).eq('id', shift.id)
    setReopeningId(null)
    if (error) {
      alert(`Gagal membuka kembali shift: ${error.message}`)
      return false
    }
    await Promise.all([fetchShifts(), fetchMyTodayShift()])
    return true
  }

  async function handleOpenShift() {
    if (!profile?.employee_id) {
      alert('Anda belum terhubung ke data karyawan.')
      return
    }
    if (!outletId) {
      alert('Outlet tidak tersedia.')
      return
    }
    const amount = Number(openCash) || 0

    if (myTodayShift?.status === 'open') {
      alert('Shift Anda hari ini sudah terbuka.')
      return
    }

    if (myTodayShift?.status === 'closed') {
      const ok = await reopenShift(myTodayShift, amount)
      if (ok) {
        setOpenModal(false)
        setOpenCash('')
      }
      return
    }

    const { error } = await supabase.from('shifts').insert({
      outlet_id: outletId,
      employee_id: profile.employee_id,
      date: today,
      open_cash: amount,
      status: 'open',
    })
    if (error) {
      if (error.code === '23505') {
        const { data: existing } = await supabase
          .from('shifts')
          .select('*')
          .eq('employee_id', profile.employee_id)
          .eq('date', today)
          .maybeSingle()
        if (existing && (existing as Shift).status === 'closed') {
          const ok = await reopenShift(existing as Shift, amount)
          if (ok) {
            setOpenModal(false)
            setOpenCash('')
          }
          return
        }
      }
      alert(error.message)
      return
    }
    if (amount > 0) {
      await supabase.from('cash_flows').insert({
        outlet_id: outletId,
        type: 'in',
        category: 'modal_awal',
        amount,
        description: 'Modal awal kasir',
      })
    }
    setOpenModal(false)
    setOpenCash('')
    await Promise.all([fetchShifts(), fetchMyTodayShift()])
  }

  async function handleCloseShift() {
    if (!closeModal) return
    const counted = Number(closeCash)
    if (isNaN(counted) || counted < 0) {
      alert('Masukkan jumlah uang di laci.')
      return
    }
    const { data: sales } = await supabase
      .from('transactions')
      .select('total, payment_method')
      .eq('shift_id', closeModal.id)
      .eq('status', 'completed')
    const cashSales = (sales ?? [])
      .filter((t: { payment_method: string }) => t.payment_method === 'cash')
      .reduce((s: number, t: { total: number }) => s + Number(t.total), 0)
    const { data: outflows } = await supabase
      .from('cash_flows')
      .select('amount')
      .eq('shift_id', closeModal.id)
      .eq('type', 'out')
    const totalOut = (outflows ?? []).reduce((s: number, r: { amount: number }) => s + Number(r.amount), 0)
    const expected = Number(closeModal.open_cash) + cashSales - totalOut
    const discrepancy = counted - expected

    const { error } = await supabase
      .from('shifts')
      .update({
        close_cash: counted,
        expected_cash: expected,
        discrepancy,
        closed_at: new Date().toISOString(),
        status: 'closed',
      })
      .eq('id', closeModal.id)

    if (error) {
      alert(error.message)
      return
    }
    setCloseModal(null)
    setCloseCash('')
    setConfirmClose(false)
    await Promise.all([fetchShifts(), fetchMyTodayShift()])
  }

  function requestCloseShift(shift: Shift) {
    setCloseModal(shift)
    setCloseCash('')
    setConfirmClose(false)
  }

  async function handleReopenFromTable(shift: Shift) {
    const isOwn = shift.employee_id === profile?.employee_id
    if (!isOwn && !canManageOthers) {
      alert('Anda tidak berhak membuka kembali shift karyawan lain.')
      return
    }
    if (shift.status !== 'closed') return
    if (shift.date !== today) {
      alert('Hanya shift hari ini yang bisa dibuka kembali.')
      return
    }
    if (!window.confirm(`Buka kembali shift ${shift.date}? Shift akan aktif lagi untuk transaksi POS.`)) return
    await reopenShift(shift)
  }

  const myOpenShift = myTodayShift?.status === 'open' ? myTodayShift : null
  const myClosedToday = myTodayShift?.status === 'closed' ? myTodayShift : null

  if (outletLoading) return <div>Memuat...</div>
  if (!outletId && !isSuperAdmin) return (
    <div className="card">
      <p className="font-medium text-gray-900 dark:text-white">Outlet belum diatur</p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
        Minta admin/manager mengaitkan karyawan ke outlet di menu <strong>Karyawan</strong> → Edit.
      </p>
    </div>
  )
  if (!outletId) return (
    <div className="card">
      <p className="font-medium text-gray-900 dark:text-white">Pilih outlet</p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
        Gunakan dropdown <strong>Outlet</strong> di header.
      </p>
    </div>
  )
  if (loading) return <div>Memuat...</div>

  return (
    <div>
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Shift & Modal Kasir</h1>
      {myOpenShift ? (
        <div className="card mt-4 inline-block">
          <p className="text-green-600 font-medium">Shift Anda hari ini ({today}) terbuka.</p>
          <p>Modal awal: Rp {Number(myOpenShift.open_cash).toLocaleString('id-ID')}</p>
          <button type="button" className="btn-primary mt-2" onClick={() => requestCloseShift(myOpenShift)}>
            Tutup Shift
          </button>
        </div>
      ) : myClosedToday && profile?.employee_id ? (
        <div className="card mt-4 inline-block">
          <p className="text-amber-600 font-medium">Shift Anda hari ini sudah ditutup.</p>
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
            Jika tertutup tidak sengaja, Anda bisa membuka kembali shift yang sama (transaksi sebelumnya tetap terhubung).
          </p>
          <button
            type="button"
            className="btn-primary mt-2"
            disabled={reopeningId === myClosedToday.id}
            onClick={() => void reopenShift(myClosedToday)}
          >
            {reopeningId === myClosedToday.id ? 'Membuka...' : 'Buka Kembali Shift'}
          </button>
        </div>
      ) : profile?.employee_id ? (
        <button type="button" className="btn-primary mt-4" onClick={() => setOpenModal(true)}>
          Buka Shift (Modal Awal)
        </button>
      ) : (
        <p className="mt-4 text-gray-600">Hubungkan akun ke data karyawan untuk buka shift.</p>
      )}

      {openModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="card max-w-sm w-full">
            <h3 className="font-semibold text-lg">
              {myClosedToday ? 'Buka Kembali Shift' : 'Modal Awal Kasir'}
            </h3>
            {myClosedToday && (
              <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                Opsional: ubah nominal modal awal. Kosongkan atau 0 untuk mempertahankan modal sebelumnya (Rp{' '}
                {Number(myClosedToday.open_cash).toLocaleString('id-ID')}).
              </p>
            )}
            <input
              type="number"
              min={0}
              placeholder={myClosedToday ? 'Modal awal (opsional)' : 'Jumlah uang modal'}
              value={openCash}
              onChange={(e) => setOpenCash(e.target.value)}
              className="input mt-2"
            />
            <div className="flex gap-2 mt-4">
              <button type="button" className="btn-secondary flex-1" onClick={() => { setOpenModal(false); setOpenCash(''); }}>Batal</button>
              <button type="button" className="btn-primary flex-1" onClick={() => void handleOpenShift()}>
                {myClosedToday ? 'Buka Kembali' : 'Buka Shift'}
              </button>
            </div>
          </div>
        </div>
      )}

      {closeModal && !confirmClose && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="card max-w-sm w-full">
            <h3 className="font-semibold text-lg">Tutup Shift</h3>
            <p className="text-sm text-gray-600 mt-1">Masukkan jumlah uang yang ada di laci saat ini.</p>
            <input
              type="number"
              min={0}
              placeholder="Uang di laci"
              value={closeCash}
              onChange={(e) => setCloseCash(e.target.value)}
              className="input mt-2"
            />
            <div className="flex gap-2 mt-4">
              <button type="button" className="btn-secondary flex-1" onClick={() => { setCloseModal(null); setCloseCash(''); }}>Batal</button>
              <button type="button" className="btn-primary flex-1" onClick={() => setConfirmClose(true)}>Lanjut</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmClose && !!closeModal}
        title="Tutup shift?"
        message="Setelah ditutup, shift tidak bisa dipakai untuk transaksi POS. Anda masih bisa membuka kembali shift hari ini jika tertutup tidak sengaja."
        confirmLabel="Ya, Tutup Shift"
        cancelLabel="Batal"
        variant="default"
        onConfirm={() => void handleCloseShift()}
        onCancel={() => setConfirmClose(false)}
      />

      <div className="card mt-6 overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-gray-200 dark:border-gray-600">
              <th className="text-left py-2">Tanggal</th>
              <th className="text-left py-2">Kasir</th>
              <th className="text-right py-2">Modal</th>
              <th className="text-right py-2">Tutup</th>
              <th className="text-right py-2">Selisih</th>
              <th className="py-2">Status</th>
              <th className="py-2">Aksi</th>
            </tr>
          </thead>
          <tbody>
            {shifts.map((s) => {
              const isOwn = s.employee_id === profile?.employee_id
              const canReopen =
                s.status === 'closed' && s.date === today && (isOwn || canManageOthers)
              return (
                <tr key={s.id} className="border-b border-gray-100 dark:border-gray-700">
                  <td className="py-2">{s.date}</td>
                  <td className="py-2">{(s as ShiftWithEmployee).employees?.nama ?? '-'}</td>
                  <td className="py-2 text-right">Rp {Number(s.open_cash).toLocaleString('id-ID')}</td>
                  <td className="py-2 text-right">{s.close_cash != null ? `Rp ${Number(s.close_cash).toLocaleString('id-ID')}` : '-'}</td>
                  <td className="py-2 text-right">{s.discrepancy != null ? `Rp ${Number(s.discrepancy).toLocaleString('id-ID')}` : '-'}</td>
                  <td className="py-2">
                    <span className={s.status === 'open' ? 'text-green-600' : 'text-gray-500'}>
                      {s.status === 'open' ? 'Aktif' : 'Tutup'}
                    </span>
                  </td>
                  <td className="py-2">
                    {s.status === 'open' && isOwn && (
                      <button type="button" className="text-sm text-primary-600 hover:underline" onClick={() => requestCloseShift(s)}>
                        Tutup
                      </button>
                    )}
                    {canReopen && (
                      <button
                        type="button"
                        className="text-sm text-primary-600 hover:underline disabled:opacity-50"
                        disabled={reopeningId === s.id}
                        onClick={() => void handleReopenFromTable(s)}
                      >
                        {reopeningId === s.id ? '...' : 'Buka kembali'}
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
