import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuthContext } from '@/contexts/AuthContext'
import { useOutlet } from '@/contexts/OutletContext'
import type { CashFlow, CashFlowCategory, Employee } from '@/types/database'

const CATEGORIES: { value: CashFlowCategory; label: string }[] = [
  { value: 'penjualan', label: 'Penjualan' },
  { value: 'modal_awal', label: 'Modal Awal' },
  { value: 'pembelian', label: 'Pembelian' },
  { value: 'gaji', label: 'Gaji' },
  { value: 'kasbon_karyawan', label: 'Kasbon Karyawan' },
  { value: 'tip', label: 'Tip (capster/barber)' },
  { value: 'tarik_tunai', label: 'Tarik Tunai' },
  { value: 'operasional', label: 'Operasional' },
  { value: 'lainnya', label: 'Lainnya' },
]

type FlowWithEmployee = CashFlow & { employees?: { nama: string } | null }

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function monthStartLocal() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

export function CashFlowPage() {
  const { profile } = useAuthContext()
  const { outletId, isSuperAdmin, loading: outletLoading } = useOutlet()
  const [flows, setFlows] = useState<CashFlow[]>([])
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [fromDate, setFromDate] = useState(monthStartLocal)
  const [toDate, setToDate] = useState(() => localDateStr())
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ type: 'in' as 'in' | 'out', category: 'lainnya' as CashFlowCategory, amount: '', description: '', employee_id: '', date: '' })
  const [showTarikTunai, setShowTarikTunai] = useState(false)
  const [tarikForm, setTarikForm] = useState({
    customer_name: '',
    employee_id: '',
    amount: '',
    admin_fee: '',
    notes: '',
    date: '',
  })
  const [tarikSubmitting, setTarikSubmitting] = useState(false)
  const [editingFlow, setEditingFlow] = useState<FlowWithEmployee | null>(null)
  const [editForm, setEditForm] = useState({
    type: 'in' as 'in' | 'out',
    category: 'lainnya' as CashFlowCategory,
    amount: '',
    description: '',
    employee_id: '',
    date: '',
  })
  const [editSubmitting, setEditSubmitting] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [employees, setEmployees] = useState<Employee[]>([])
  const canAdd = profile?.role === 'super_admin' || profile?.role === 'manager' || profile?.role === 'karyawan'
  const canEditDelete = profile?.role === 'super_admin'

  useEffect(() => {
    if (!outletId && !isSuperAdmin) return
    if (!outletId) return
    fetchFlows()
  }, [outletId, fromDate, toDate, isSuperAdmin])

  useEffect(() => {
    if (!outletId) return
    supabase.from('employees').select('id, nama').eq('outlet_id', outletId).eq('is_active', true).order('nama').then(({ data }) => setEmployees((data as Employee[]) ?? []))
  }, [outletId])

  async function fetchFlows() {
    if (!outletId) return
    setLoading(true)
    setFetchError(null)
    const start = `${fromDate}T00:00:00`
    const end = `${toDate}T23:59:59.999`
    const base = supabase
      .from('cash_flows')
      .select('*, employees(nama)')
      .eq('outlet_id', outletId)
      .gte('created_at', start)
      .lte('created_at', end)
      .order('created_at', { ascending: false })
    const { data, error } = await base
    if (error) {
      const { data: fallback, error: err2 } = await supabase
        .from('cash_flows')
        .select('*')
        .eq('outlet_id', outletId)
        .gte('created_at', start)
        .lte('created_at', end)
        .order('created_at', { ascending: false })
      if (err2) {
        setFetchError(err2.message)
        setFlows([])
      } else {
        setFlows((fallback as FlowWithEmployee[]) ?? [])
      }
    } else {
      setFlows((data as FlowWithEmployee[]) ?? [])
    }
    setLoading(false)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!outletId) return
    const amount = Number(form.amount)
    if (!amount || amount <= 0) {
      alert('Nominal harus lebih dari 0')
      return
    }
    if (form.category === 'tarik_tunai' && form.type === 'out' && !form.employee_id) {
      alert('Pilih karyawan yang menarik tunai')
      return
    }
    const customCreatedAt = form.date ? new Date(form.date).toISOString() : undefined
    const payload = {
      outlet_id: outletId,
      type: form.type,
      category: form.category,
      amount,
      description: form.description || null,
      ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
    }
    let { error } = await supabase.from('cash_flows').insert({
      ...payload,
      ...(form.category === 'tarik_tunai' && form.employee_id ? { employee_id: form.employee_id } : {}),
    })
    if (error && error.message.includes('employee_id')) {
      const retry = await supabase.from('cash_flows').insert(payload)
      error = retry.error
    }
    if (error) {
      alert(error.message)
      return
    }
    setShowForm(false)
    setForm({ type: 'in', category: 'lainnya', amount: '', description: '', employee_id: '', date: '' })
    fetchFlows()
  }

  async function handleTarikTunaiSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!outletId) return
    const amount = Number(tarikForm.amount.replace(/\D/g, ''))
    const adminFee = Number(tarikForm.admin_fee.replace(/\D/g, '')) || 0
    if (!amount || amount <= 0) {
      alert('Nominal tarik tunai harus lebih dari 0')
      return
    }
    setTarikSubmitting(true)
    try {
      let activeShiftId: string | null = null
      if (profile?.employee_id) {
        const todayStr = localDateStr()
        const { data: openShift } = await supabase
          .from('shifts')
          .select('id')
          .eq('employee_id', profile.employee_id)
          .eq('date', todayStr)
          .eq('status', 'open')
          .maybeSingle()
        activeShiftId = openShift?.id ?? null
      }

      const empName = tarikForm.employee_id
        ? employees.find((emp) => emp.id === tarikForm.employee_id)?.nama
        : null
      const who = tarikForm.customer_name.trim() || empName || 'Pelanggan'
      const customCreatedAt = tarikForm.date ? new Date(tarikForm.date).toISOString() : undefined
      const noteSuffix = tarikForm.notes.trim() ? ` (${tarikForm.notes.trim()})` : ''
      const totalQrisIn = amount + adminFee

      // 1. Pemasukan via QRIS
      const { error: inErr } = await supabase.from('cash_flows').insert({
        outlet_id: outletId,
        shift_id: activeShiftId,
        type: 'in',
        category: 'tarik_tunai',
        amount: totalQrisIn,
        description: `Tarik Tunai QRIS Masuk - ${who}${adminFee > 0 ? ` (termasuk admin Rp ${adminFee.toLocaleString('id-ID')})` : ''}${noteSuffix}`,
        reference_type: 'tarik_tunai_qris',
        ...(tarikForm.employee_id ? { employee_id: tarikForm.employee_id } : {}),
        ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
      })
      if (inErr) throw inErr

      // 2. Pengeluaran uang tunai dari laci kasir
      const { error: outErr } = await supabase.from('cash_flows').insert({
        outlet_id: outletId,
        shift_id: activeShiftId,
        type: 'out',
        category: 'tarik_tunai',
        amount,
        description: `Tarik Tunai Kas Keluar - ${who}${noteSuffix}`,
        reference_type: 'tarik_tunai_cash',
        ...(tarikForm.employee_id ? { employee_id: tarikForm.employee_id } : {}),
        ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
      })
      if (outErr) throw outErr

      setShowTarikTunai(false)
      setTarikForm({ customer_name: '', employee_id: '', amount: '', admin_fee: '', notes: '', date: '' })
      fetchFlows()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal menyimpan tarik tunai')
    } finally {
      setTarikSubmitting(false)
    }
  }

  function openEditModal(f: FlowWithEmployee) {
    const d = new Date(f.created_at)
    const pad = (n: number) => String(n).padStart(2, '0')
    const localDatetime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
    setEditingFlow(f)
    setEditForm({
      type: f.type,
      category: f.category,
      amount: String(Math.round(Number(f.amount) || 0)),
      description: f.description ?? '',
      employee_id: f.employee_id ?? '',
      date: localDatetime,
    })
  }

  async function handleEditSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!editingFlow) return
    const amount = Number(editForm.amount)
    if (!amount || amount <= 0) {
      alert('Nominal harus lebih dari 0')
      return
    }
    setEditSubmitting(true)
    try {
      const customCreatedAt = editForm.date ? new Date(editForm.date).toISOString() : undefined
      const basePayload = {
        type: editForm.type,
        category: editForm.category,
        amount,
        description: editForm.description.trim() || null,
        ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
      }
      let { error } = await supabase
        .from('cash_flows')
        .update({
          ...basePayload,
          employee_id: editForm.employee_id || null,
        })
        .eq('id', editingFlow.id)
      if (error && error.message.includes('employee_id')) {
        const retry = await supabase.from('cash_flows').update(basePayload).eq('id', editingFlow.id)
        error = retry.error
      }
      if (error) throw error
      setEditingFlow(null)
      await fetchFlows()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal mengubah arus kas')
    } finally {
      setEditSubmitting(false)
    }
  }

  async function handleDeleteFlow(f: FlowWithEmployee) {
    const label = CATEGORIES.find((c) => c.value === f.category)?.label ?? f.category
    const nominal = Number(f.amount).toLocaleString('id-ID')
    const extraNote =
      f.reference_type === 'transaction'
        ? '\n\nCatatan: entri ini berasal dari transaksi POS (tidak otomatis menghapus transaksi di Laporan).'
        : f.reference_type === 'employee_kasbon'
        ? '\n\nCatatan: entri ini berasal dari Kasbon karyawan.'
        : ''
    if (!window.confirm(`Yakin hapus arus kas ${label} (Rp ${nominal})?${extraNote}`)) {
      return
    }
    setDeletingId(f.id)
    try {
      const { error } = await supabase.from('cash_flows').delete().eq('id', f.id)
      if (error) throw error
      await fetchFlows()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal menghapus arus kas')
    } finally {
      setDeletingId(null)
    }
  }

  const totalIn = flows.filter((f) => f.type === 'in').reduce((s, f) => s + Number(f.amount), 0)
  const totalOut = flows.filter((f) => f.type === 'out').reduce((s, f) => s + Number(f.amount), 0)
  const balance = totalIn - totalOut

  if (outletLoading) return <div>Memuat...</div>
  if (!outletId && !isSuperAdmin) return (
    <div className="card">
      <p className="font-medium text-gray-900 dark:text-white">Outlet belum diatur</p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
        Minta admin/manager buka menu <strong>Karyawan</strong> → Edit → pastikan <strong>Outlet</strong> terisi lalu simpan.
      </p>
    </div>
  )
  if (!outletId) return (
    <div className="card">
      <p className="font-medium text-gray-900 dark:text-white">Pilih outlet</p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
        Gunakan dropdown <strong>Outlet</strong> di header untuk melihat arus kas outlet tersebut.
      </p>
    </div>
  )
  if (loading) return <div>Memuat...</div>

  return (
    <div>
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Arus Kas</h1>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
        <div className="card">
          <p className="text-sm text-gray-600 dark:text-gray-400">Total Pemasukan</p>
          <p className="text-xl font-bold text-green-600">Rp {totalIn.toLocaleString('id-ID')}</p>
        </div>
        <div className="card">
          <p className="text-sm text-gray-600 dark:text-gray-400">Total Pengeluaran</p>
          <p className="text-xl font-bold text-red-600">Rp {totalOut.toLocaleString('id-ID')}</p>
        </div>
        <div className="card">
          <p className="text-sm text-gray-600 dark:text-gray-400">Saldo</p>
          <p className="text-xl font-bold">Rp {balance.toLocaleString('id-ID')}</p>
        </div>
      </div>
      <div className="card mt-4 flex gap-4 flex-wrap items-center">
        <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="input w-40" />
        <span>s/d</span>
        <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="input w-40" />
        {canAdd && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" onClick={() => setShowForm(true)}>
              Tambah Pemasukan/Pengeluaran
            </button>
            <button
              type="button"
              className="btn-secondary border-violet-300 dark:border-violet-700 text-violet-700 dark:text-violet-300"
              onClick={() => setShowTarikTunai(true)}
            >
              Tarik Tunai (QRIS → Tunai)
            </button>
          </div>
        )}
      </div>
      {showForm && (
        <form onSubmit={handleSubmit} className="card mt-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Tipe</label>
            <select value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as 'in' | 'out' }))} className="input">
              <option value="in">Pemasukan</option>
              <option value="out">Pengeluaran</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Kategori</label>
            <select value={form.category} onChange={(e) => {
              const cat = e.target.value as CashFlowCategory
              setForm((f) => ({ ...f, category: cat, type: cat === 'tarik_tunai' ? 'out' : f.type }))
            }} className="input">
              {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Nominal</label>
            <input type="number" min={0} step={0.01} value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} className="input" required />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Tanggal & Jam (Backdate)</label>
            <input type="datetime-local" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} className="input" />
            <p className="text-xs text-gray-500 mt-0.5">Kosongkan = waktu saat ini</p>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Keterangan</label>
            <input type="text" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} className="input" />
          </div>
          {form.category === 'tarik_tunai' && form.type === 'out' && (
            <div>
              <label className="block text-sm font-medium mb-1">Karyawan yang menarik *</label>
              <select value={form.employee_id} onChange={(e) => setForm((f) => ({ ...f, employee_id: e.target.value }))} className="input" required>
                <option value="">Pilih karyawan</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>{e.nama}</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">Karyawan yang menarik tunai (karena terima QRIS/transfer ke rekening pribadi)</p>
            </div>
          )}
          <div className="flex gap-2">
            <button type="submit" className="btn-primary">Simpan</button>
            <button type="button" className="btn-secondary" onClick={() => setShowForm(false)}>Batal</button>
          </div>
        </form>
      )}
      {showTarikTunai && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="card w-full max-w-md bg-white dark:bg-gray-900 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Tarik Tunai (QRIS → Tunai)</h3>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Pelanggan/karyawan bayar via QRIS dan menerima uang tunai dari kasir. Sistem mencatat QRIS masuk dan kas tunai keluar otomatis.
            </p>
            <form onSubmit={handleTarikTunaiSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Nama Pelanggan / Penarik
                </label>
                <input
                  type="text"
                  value={tarikForm.customer_name}
                  onChange={(e) => setTarikForm((f) => ({ ...f, customer_name: e.target.value }))}
                  className="input mt-1"
                  placeholder="Contoh: Budi (opsional)"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Atau Pilih Karyawan (Opsional)
                </label>
                <select
                  value={tarikForm.employee_id}
                  onChange={(e) => setTarikForm((f) => ({ ...f, employee_id: e.target.value }))}
                  className="input mt-1"
                >
                  <option value="">Bukan karyawan / umum</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>{emp.nama}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Nominal Tunai Diberikan (Rp) *
                </label>
                <input
                  type="text"
                  value={tarikForm.amount}
                  onChange={(e) => setTarikForm((f) => ({ ...f, amount: e.target.value.replace(/\D/g, '') }))}
                  className="input mt-1"
                  placeholder="100000"
                  inputMode="numeric"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Biaya Admin / Jasa (Rp)
                </label>
                <input
                  type="text"
                  value={tarikForm.admin_fee}
                  onChange={(e) => setTarikForm((f) => ({ ...f, admin_fee: e.target.value.replace(/\D/g, '') }))}
                  className="input mt-1"
                  placeholder="0 (opsional, misal 2000)"
                  inputMode="numeric"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Tanggal & Jam (Opsional / Backdate)
                </label>
                <input
                  type="datetime-local"
                  value={tarikForm.date}
                  onChange={(e) => setTarikForm((f) => ({ ...f, date: e.target.value }))}
                  className="input mt-1"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Keterangan</label>
                <input
                  type="text"
                  value={tarikForm.notes}
                  onChange={(e) => setTarikForm((f) => ({ ...f, notes: e.target.value }))}
                  className="input mt-1"
                  placeholder="Opsional"
                />
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-3 text-sm space-y-1">
                <div className="flex justify-between">
                  <span className="text-gray-600 dark:text-gray-400">QRIS Masuk</span>
                  <span className="font-medium text-emerald-600 tabular-nums">
                    + Rp {((Number(tarikForm.amount) || 0) + (Number(tarikForm.admin_fee) || 0)).toLocaleString('id-ID')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-600 dark:text-gray-400">Kas Tunai Keluar</span>
                  <span className="font-medium text-rose-600 tabular-nums">
                    − Rp {(Number(tarikForm.amount) || 0).toLocaleString('id-ID')}
                  </span>
                </div>
              </div>
              <div className="flex gap-2 pt-2">
                <button type="submit" className="btn-primary flex-1" disabled={tarikSubmitting}>
                  {tarikSubmitting ? 'Menyimpan...' : 'Simpan Tarik Tunai'}
                </button>
                <button
                  type="button"
                  className="btn-secondary flex-1"
                  onClick={() => {
                    setShowTarikTunai(false)
                    setTarikForm({ customer_name: '', employee_id: '', amount: '', admin_fee: '', notes: '', date: '' })
                  }}
                >
                  Batal
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {fetchError && (
        <p className="mt-4 text-sm text-red-600">Gagal memuat data: {fetchError}</p>
      )}
      <div className="card mt-4 overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-gray-200 dark:border-gray-600">
              <th className="text-left py-2">Tanggal</th>
              <th className="text-left py-2">Tipe</th>
              <th className="text-left py-2">Kategori</th>
              <th className="text-right py-2">Nominal</th>
              <th className="text-left py-2">Keterangan</th>
              <th className="text-left py-2">Karyawan</th>
              {canEditDelete && <th className="text-right py-2">Aksi</th>}
            </tr>
          </thead>
          <tbody>
            {flows.length === 0 && (
              <tr>
                <td colSpan={canEditDelete ? 7 : 6} className="py-6 text-center text-gray-500">
                  Tidak ada arus kas pada periode {fromDate} s/d {toDate}. Ubah rentang tanggal atau tambah pemasukan/pengeluaran.
                </td>
              </tr>
            )}
            {flows.map((f) => (
              <tr key={f.id} className="border-b border-gray-100 dark:border-gray-700">
                <td className="py-2">{new Date(f.created_at).toLocaleString('id-ID')}</td>
                <td className="py-2">{f.type === 'in' ? 'Masuk' : 'Keluar'}</td>
                <td className="py-2">{CATEGORIES.find((c) => c.value === f.category)?.label ?? f.category}</td>
                <td className={`py-2 text-right ${f.type === 'in' ? 'text-green-600' : 'text-red-600'}`}>
                  {f.type === 'in' ? '+' : '-'} Rp {Number(f.amount).toLocaleString('id-ID')}
                </td>
                <td className="py-2">{f.description || '-'}</td>
                <td className="py-2">{(f as FlowWithEmployee).employees?.nama ?? '-'}</td>
                {canEditDelete && (
                  <td className="py-2 text-right space-x-1.5 whitespace-nowrap">
                    <button
                      type="button"
                      className="btn-secondary text-xs py-1 px-2.5"
                      onClick={() => openEditModal(f as FlowWithEmployee)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="text-xs py-1 px-2.5 rounded-lg border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50"
                      disabled={deletingId === f.id}
                      onClick={() => void handleDeleteFlow(f as FlowWithEmployee)}
                    >
                      {deletingId === f.id ? '...' : 'Hapus'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editingFlow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="card w-full max-w-md bg-white dark:bg-gray-900 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Edit Arus Kas</h3>
            <form onSubmit={handleEditSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-sm font-medium mb-1">Tipe</label>
                <select
                  value={editForm.type}
                  onChange={(e) => setEditForm((f) => ({ ...f, type: e.target.value as 'in' | 'out' }))}
                  className="input"
                >
                  <option value="in">Pemasukan</option>
                  <option value="out">Pengeluaran</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Kategori</label>
                <select
                  value={editForm.category}
                  onChange={(e) => setEditForm((f) => ({ ...f, category: e.target.value as CashFlowCategory }))}
                  className="input"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Nominal (Rp) *</label>
                <input
                  type="number"
                  min={0.01}
                  step={0.01}
                  value={editForm.amount}
                  onChange={(e) => setEditForm((f) => ({ ...f, amount: e.target.value }))}
                  className="input"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Tanggal & Jam (Backdate)</label>
                <input
                  type="datetime-local"
                  value={editForm.date}
                  onChange={(e) => setEditForm((f) => ({ ...f, date: e.target.value }))}
                  className="input"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Keterangan</label>
                <input
                  type="text"
                  value={editForm.description}
                  onChange={(e) => setEditForm((f) => ({ ...f, description: e.target.value }))}
                  className="input"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Karyawan (Opsional)</label>
                <select
                  value={editForm.employee_id}
                  onChange={(e) => setEditForm((f) => ({ ...f, employee_id: e.target.value }))}
                  className="input"
                >
                  <option value="">Tidak ada</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>{emp.nama}</option>
                  ))}
                </select>
              </div>
              <div className="flex gap-2 pt-2">
                <button type="submit" className="btn-primary flex-1" disabled={editSubmitting}>
                  {editSubmitting ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
                <button
                  type="button"
                  className="btn-secondary flex-1"
                  onClick={() => setEditingFlow(null)}
                >
                  Batal
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
