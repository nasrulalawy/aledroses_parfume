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

function localTimeHHMM(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function isShiftOverdue(shift: Shift, shiftEndTime: string, today: string, nowTime: string): boolean {
  if (shift.status !== 'open') return false
  if (shift.date < today) return true
  if (shift.date === today && nowTime >= shiftEndTime) return true
  return false
}

export function ShiftsPage() {
  const { profile } = useAuthContext()
  const { outletId, outlet, isSuperAdmin, loading: outletLoading } = useOutlet()
  const [shifts, setShifts] = useState<ShiftWithEmployee[]>([])
  const [loading, setLoading] = useState(true)
  const [openModal, setOpenModal] = useState(false)
  const [closeModal, setCloseModal] = useState<Shift | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const [openCash, setOpenCash] = useState('')
  const [closeCash, setCloseCash] = useState('')
  const [editCashModal, setEditCashModal] = useState<Shift | null>(null)
  const [editCashValue, setEditCashValue] = useState('')
  const [savingEditCash, setSavingEditCash] = useState(false)
  const [shiftEndInput, setShiftEndInput] = useState('21:00')
  const [savingShiftEnd, setSavingShiftEnd] = useState(false)
  const [nowTime, setNowTime] = useState(() => localTimeHHMM())
  const [myTodayShift, setMyTodayShift] = useState<Shift | null>(null)
  const [reopeningId, setReopeningId] = useState<string | null>(null)
  const today = localDateStr()

  const canManageOthers =
    profile?.role === 'super_admin' || profile?.role === 'manager'

  useEffect(() => {
    const stored = outletId ? localStorage.getItem(`shift_end_time_${outletId}`) : null
    setShiftEndInput(outlet?.shift_end_time || stored || '21:00')
  }, [outletId, outlet?.shift_end_time])

  useEffect(() => {
    const timer = window.setInterval(() => setNowTime(localTimeHHMM()), 30000)
    return () => window.clearInterval(timer)
  }, [])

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

    const { data: insertedShift, error } = await supabase
      .from('shifts')
      .insert({
        outlet_id: outletId,
        employee_id: profile.employee_id,
        date: today,
        open_cash: amount,
        status: 'open',
      })
      .select('id')
      .single()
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
    if (amount > 0 && insertedShift?.id) {
      await supabase.from('cash_flows').insert({
        outlet_id: outletId,
        shift_id: insertedShift.id,
        type: 'in',
        category: 'modal_awal',
        amount,
        description: 'Modal awal kasir',
        reference_type: 'shift',
        reference_id: insertedShift.id,
      })
    }
    setOpenModal(false)
    setOpenCash('')
    await Promise.all([fetchShifts(), fetchMyTodayShift()])
  }

  function requestEditOpenCash(shift: Shift) {
    setEditCashModal(shift)
    setEditCashValue(String(Number(shift.open_cash) || 0))
  }

  async function handleSaveEditOpenCash() {
    if (!editCashModal || !outletId) return
    const newAmount = Number(editCashValue)
    if (Number.isNaN(newAmount) || newAmount < 0) {
      alert('Masukkan nominal modal awal yang valid (minimal 0).')
      return
    }
    setSavingEditCash(true)
    try {
      const { error } = await supabase
        .from('shifts')
        .update({ open_cash: newAmount })
        .eq('id', editCashModal.id)
      if (error) throw error

      // Sinkronkan entri modal_awal di cash_flows jika ada
      const { data: existingCf } = await supabase
        .from('cash_flows')
        .select('id')
        .eq('reference_type', 'shift')
        .eq('reference_id', editCashModal.id)
        .eq('category', 'modal_awal')
        .maybeSingle()

      if (existingCf?.id) {
        if (newAmount > 0) {
          await supabase.from('cash_flows').update({ amount: newAmount }).eq('id', existingCf.id)
        } else {
          await supabase.from('cash_flows').delete().eq('id', existingCf.id)
        }
      } else if (newAmount > 0) {
        await supabase.from('cash_flows').insert({
          outlet_id: outletId,
          shift_id: editCashModal.id,
          type: 'in',
          category: 'modal_awal',
          amount: newAmount,
          description: 'Modal awal kasir (koreksi)',
          reference_type: 'shift',
          reference_id: editCashModal.id,
        })
      }

      setEditCashModal(null)
      setEditCashValue('')
      await Promise.all([fetchShifts(), fetchMyTodayShift()])
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Gagal mengubah modal awal')
    } finally {
      setSavingEditCash(false)
    }
  }

  async function handleSaveShiftEndTime() {
    if (!outletId) return
    if (!/^\d{2}:\d{2}$/.test(shiftEndInput)) {
      alert('Format jam tidak valid (gunakan HH:MM).')
      return
    }
    setSavingShiftEnd(true)
    localStorage.setItem(`shift_end_time_${outletId}`, shiftEndInput)
    const { error } = await supabase
      .from('outlets')
      .update({ shift_end_time: shiftEndInput })
      .eq('id', outletId)
    setSavingShiftEnd(false)
    if (error) {
      alert(`Jam tutup shift disimpan secara lokal (${shiftEndInput}). Catatan DB: ${error.message}`)
    } else {
      alert(`Jam tutup shift diperbarui ke ${shiftEndInput}.`)
    }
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
      .select('total, payment_method, cash_amount')
      .eq('shift_id', closeModal.id)
      .eq('status', 'completed')
    const cashSales = (sales ?? []).reduce((s: number, t: { total: number; payment_method: string; cash_amount?: number | null }) => {
      if (t.payment_method === 'cash') return s + Number(t.total)
      if (t.payment_method === 'qris_cash') return s + Number(t.cash_amount ?? 0)
      return s
    }, 0)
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
  const myOpenOverdue = myOpenShift ? isShiftOverdue(myOpenShift, shiftEndInput, today, nowTime) : false
  const anyOverdueShifts = shifts.filter((s) => isShiftOverdue(s, shiftEndInput, today, nowTime))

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
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Shift & Modal Kasir</h1>
        <div className="flex items-center gap-2 text-sm">
          <span className="text-gray-600 dark:text-gray-400">Jam tutup shift:</span>
          {canManageOthers ? (
            <>
              <input
                type="time"
                value={shiftEndInput}
                onChange={(e) => setShiftEndInput(e.target.value)}
                className="input w-28 py-1 text-sm"
              />
              <button
                type="button"
                className="btn-secondary text-xs py-1.5 px-2.5"
                disabled={savingShiftEnd}
                onClick={() => void handleSaveShiftEndTime()}
              >
                {savingShiftEnd ? '...' : 'Simpan'}
              </button>
            </>
          ) : (
            <span className="font-semibold text-gray-900 dark:text-white">{shiftEndInput}</span>
          )}
        </div>
      </div>

      {myOpenOverdue && myOpenShift && (
        <div className="mt-4 p-4 rounded-xl bg-red-50 dark:bg-red-900/25 border border-red-300 dark:border-red-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-semibold text-red-800 dark:text-red-200">
              Peringatan: Sudah lewat jam tutup shift ({shiftEndInput})!
            </p>
            <p className="text-sm text-red-700 dark:text-red-300 mt-0.5">
              Shift Anda tanggal {myOpenShift.date} masih terbuka. Segera lakukan Tutup Shift dan hitung uang laci.
            </p>
          </div>
          <button type="button" className="btn-primary bg-red-600 hover:bg-red-700" onClick={() => requestCloseShift(myOpenShift)}>
            Tutup Shift Sekarang
          </button>
        </div>
      )}

      {!myOpenOverdue && anyOverdueShifts.length > 0 && canManageOthers && (
        <div className="mt-4 p-4 rounded-xl bg-amber-50 dark:bg-amber-900/25 border border-amber-300 dark:border-amber-800">
          <p className="font-semibold text-amber-800 dark:text-amber-200">
            Peringatan: Ada {anyOverdueShifts.length} shift yang belum ditutup melewati jam shift ({shiftEndInput}).
          </p>
          <p className="text-sm text-amber-700 dark:text-amber-300 mt-0.5">
            {anyOverdueShifts.map((s) => `${s.employees?.nama ?? 'Kasir'} (${s.date})`).join(', ')}
          </p>
        </div>
      )}

      {myOpenShift ? (
        <div className="card mt-4 inline-block">
          <p className="text-green-600 font-medium">Shift Anda hari ini ({today}) terbuka.</p>
          <p className="mt-1">Modal awal: Rp {Number(myOpenShift.open_cash).toLocaleString('id-ID')}</p>
          <div className="flex flex-wrap gap-2 mt-3">
            <button type="button" className="btn-primary" onClick={() => requestCloseShift(myOpenShift)}>
              Tutup Shift
            </button>
            <button type="button" className="btn-secondary" onClick={() => requestEditOpenCash(myOpenShift)}>
              Edit Modal Awal
            </button>
          </div>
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

      {editCashModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="card max-w-sm w-full">
            <h3 className="font-semibold text-lg">Edit Modal Awal</h3>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Koreksi nominal modal awal untuk shift tanggal {editCashModal.date}.
            </p>
            <input
              type="number"
              min={0}
              placeholder="Nominal modal awal (Rp)"
              value={editCashValue}
              onChange={(e) => setEditCashValue(e.target.value)}
              className="input mt-3"
            />
            <div className="flex gap-2 mt-4">
              <button
                type="button"
                className="btn-secondary flex-1"
                onClick={() => {
                  setEditCashModal(null)
                  setEditCashValue('')
                }}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn-primary flex-1"
                disabled={savingEditCash}
                onClick={() => void handleSaveEditOpenCash()}
              >
                {savingEditCash ? 'Menyimpan...' : 'Simpan'}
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
              const canEditCash = s.status === 'open' && (isOwn || canManageOthers)
              const overdue = isShiftOverdue(s, shiftEndInput, today, nowTime)
              return (
                <tr key={s.id} className="border-b border-gray-100 dark:border-gray-700">
                  <td className="py-2">{s.date}</td>
                  <td className="py-2">{(s as ShiftWithEmployee).employees?.nama ?? '-'}</td>
                  <td className="py-2 text-right">Rp {Number(s.open_cash).toLocaleString('id-ID')}</td>
                  <td className="py-2 text-right">{s.close_cash != null ? `Rp ${Number(s.close_cash).toLocaleString('id-ID')}` : '-'}</td>
                  <td className="py-2 text-right">{s.discrepancy != null ? `Rp ${Number(s.discrepancy).toLocaleString('id-ID')}` : '-'}</td>
                  <td className="py-2">
                    <span className={s.status === 'open' ? (overdue ? 'text-red-600 font-medium' : 'text-green-600') : 'text-gray-500'}>
                      {s.status === 'open' ? (overdue ? 'Aktif (Lewat Jam)' : 'Aktif') : 'Tutup'}
                    </span>
                  </td>
                  <td className="py-2 space-x-2">
                    {s.status === 'open' && isOwn && (
                      <button type="button" className="text-sm text-primary-600 hover:underline" onClick={() => requestCloseShift(s)}>
                        Tutup
                      </button>
                    )}
                    {canEditCash && (
                      <button type="button" className="text-sm text-amber-600 hover:underline" onClick={() => requestEditOpenCash(s)}>
                        Edit Modal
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
