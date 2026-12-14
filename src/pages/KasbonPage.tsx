import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuthContext } from '@/contexts/AuthContext'
import { useOutlet } from '@/contexts/OutletContext'
import type {
  Employee,
  EmployeeKasbon,
  EmployeeKasbonPayment,
  KasbonPaymentMethod,
} from '@/types/database'

type KasbonWithEmployee = EmployeeKasbon & { employees?: { nama: string } | null }
type PaymentWithEmployee = EmployeeKasbonPayment & { employees?: { nama: string } | null }

const PAYMENT_METHOD_LABELS: Record<KasbonPaymentMethod, string> = {
  tunai: 'Tunai',
  transfer: 'Transfer',
  potong_gaji: 'Potong Gaji',
}

export function KasbonPage() {
  const { profile } = useAuthContext()
  const { outletId, isSuperAdmin } = useOutlet()
  const [list, setList] = useState<KasbonWithEmployee[]>([])
  const [payments, setPayments] = useState<PaymentWithEmployee[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ employee_id: '', amount: '', notes: '', date: '' })
  const [submitting, setSubmitting] = useState(false)

  const [payingKasbon, setPayingKasbon] = useState<KasbonWithEmployee | null>(null)
  const [payForm, setPayForm] = useState<{
    amount: string
    payment_method: KasbonPaymentMethod
    notes: string
    date: string
  }>({ amount: '', payment_method: 'tunai', notes: '', date: '' })
  const [paySubmitting, setPaySubmitting] = useState(false)

  const [editingKasbon, setEditingKasbon] = useState<KasbonWithEmployee | null>(null)
  const [editForm, setEditForm] = useState({ amount: '', notes: '', date: '' })
  const [editSubmitting, setEditSubmitting] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const canAdd = profile?.role === 'super_admin' || profile?.role === 'manager' || profile?.role === 'karyawan'

  useEffect(() => {
    if (!outletId && !isSuperAdmin) return
    if (!outletId) return
    fetchAll()
  }, [outletId, isSuperAdmin])

  async function fetchAll() {
    setLoading(true)
    await Promise.all([fetchKasbon(), fetchPayments(), fetchEmployees()])
    setLoading(false)
  }

  async function fetchKasbon() {
    if (!outletId) return
    const { data } = await supabase
      .from('employee_kasbon')
      .select('id, outlet_id, employee_id, amount, paid_amount, notes, created_at, employees(nama)')
      .eq('outlet_id', outletId)
      .order('created_at', { ascending: false })
    setList((data as unknown as KasbonWithEmployee[]) ?? [])
  }

  async function fetchPayments() {
    if (!outletId) return
    const { data } = await supabase
      .from('employee_kasbon_payments')
      .select('id, outlet_id, kasbon_id, employee_id, amount, payment_method, notes, created_at, employees(nama)')
      .eq('outlet_id', outletId)
      .order('created_at', { ascending: false })
    setPayments((data as unknown as PaymentWithEmployee[]) ?? [])
  }

  async function fetchEmployees() {
    if (!outletId) return
    const { data } = await supabase
      .from('employees')
      .select('*')
      .eq('outlet_id', outletId)
      .eq('is_active', true)
      .order('nama')
    setEmployees((data as Employee[]) ?? [])
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!outletId) return
    const amount = Number(form.amount.replace(/\D/g, ''))
    if (!amount || amount <= 0) {
      alert('Nominal harus lebih dari 0')
      return
    }
    if (!form.employee_id) {
      alert('Pilih karyawan terlebih dahulu')
      return
    }
    setSubmitting(true)
    try {
      const customCreatedAt = form.date ? new Date(form.date).toISOString() : undefined
      const { data: inserted, error: kasbonErr } = await supabase
        .from('employee_kasbon')
        .insert({
          outlet_id: outletId,
          employee_id: form.employee_id,
          amount,
          notes: form.notes.trim() || null,
          ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
        })
        .select('id')
        .single()
      if (kasbonErr) throw kasbonErr

      const emp = employees.find((e) => e.id === form.employee_id)
      await supabase.from('cash_flows').insert({
        outlet_id: outletId,
        type: 'out',
        category: 'kasbon_karyawan',
        amount,
        description: `Kasbon - ${emp?.nama ?? '-'}${form.date ? ' (Backdate)' : ''}`,
        reference_type: 'employee_kasbon',
        reference_id: inserted?.id ?? null,
        ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
      })

      setShowForm(false)
      setForm({ employee_id: '', amount: '', notes: '', date: '' })
      await fetchKasbon()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal menyimpan kasbon')
    } finally {
      setSubmitting(false)
    }
  }

  function openPayModal(k: KasbonWithEmployee) {
    const remaining = Math.max(0, Number(k.amount) - Number(k.paid_amount ?? 0))
    setPayingKasbon(k)
    setPayForm({
      amount: String(remaining),
      payment_method: 'tunai',
      notes: '',
      date: '',
    })
  }

  async function handlePaySubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!payingKasbon) return
    const amount = Number(payForm.amount.replace(/\D/g, ''))
    const remaining = Math.max(0, Number(payingKasbon.amount) - Number(payingKasbon.paid_amount ?? 0))
    if (!amount || amount <= 0) {
      alert('Nominal pembayaran harus lebih dari 0')
      return
    }
    if (amount > remaining) {
      alert(`Nominal melebihi sisa bon (Rp ${remaining.toLocaleString('id-ID')})`)
      return
    }
    setPaySubmitting(true)
    try {
      const customCreatedAt = payForm.date ? new Date(payForm.date).toISOString() : null
      const { data, error } = await supabase.rpc('pay_employee_kasbon', {
        p_kasbon_id: payingKasbon.id,
        p_amount: amount,
        p_payment_method: payForm.payment_method,
        p_notes: payForm.notes.trim() || null,
        ...(customCreatedAt ? { p_created_at: customCreatedAt } : {}),
      })
      if (error) throw error
      const res = data as { ok?: boolean; error?: string } | null
      if (!res?.ok) {
        throw new Error(res?.error || 'Gagal mencatat pembayaran bon')
      }
      setPayingKasbon(null)
      setPayForm({ amount: '', payment_method: 'tunai', notes: '', date: '' })
      await Promise.all([fetchKasbon(), fetchPayments()])
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal mencatat pembayaran bon')
    } finally {
      setPaySubmitting(false)
    }
  }

  function openEditModal(k: KasbonWithEmployee) {
    const d = new Date(k.created_at)
    const pad = (n: number) => String(n).padStart(2, '0')
    const localDatetime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
    setEditingKasbon(k)
    setEditForm({
      amount: String(Math.round(Number(k.amount) || 0)),
      notes: k.notes ?? '',
      date: localDatetime,
    })
  }

  async function handleEditSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!editingKasbon) return
    const amount = Number(editForm.amount.replace(/\D/g, ''))
    const paid = Number(editingKasbon.paid_amount ?? 0)
    if (!amount || amount <= 0) {
      alert('Nominal kasbon harus lebih dari 0')
      return
    }
    if (amount < paid) {
      alert(`Nominal tidak boleh lebih kecil dari jumlah yang sudah dibayar (Rp ${paid.toLocaleString('id-ID')})`)
      return
    }
    setEditSubmitting(true)
    try {
      const customCreatedAt = editForm.date ? new Date(editForm.date).toISOString() : null
      const { data, error } = await supabase.rpc('update_employee_kasbon', {
        p_kasbon_id: editingKasbon.id,
        p_amount: amount,
        p_notes: editForm.notes.trim() || null,
        ...(customCreatedAt ? { p_created_at: customCreatedAt } : {}),
      })
      if (error) {
        // Fallback jika RPC update_employee_kasbon belum dijalankan di DB
        if (error.message.includes('update_employee_kasbon')) {
          const { error: upErr } = await supabase
            .from('employee_kasbon')
            .update({
              amount,
              notes: editForm.notes.trim() || null,
              ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
            })
            .eq('id', editingKasbon.id)
          if (upErr) throw upErr
          await supabase
            .from('cash_flows')
            .update({
              amount,
              ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
            })
            .eq('reference_type', 'employee_kasbon')
            .eq('reference_id', editingKasbon.id)
        } else {
          throw error
        }
      } else {
        const res = data as { ok?: boolean; error?: string } | null
        if (!res?.ok) throw new Error(res?.error || 'Gagal memperbarui kasbon')
      }
      setEditingKasbon(null)
      setEditForm({ amount: '', notes: '', date: '' })
      await fetchKasbon()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal memperbarui kasbon')
    } finally {
      setEditSubmitting(false)
    }
  }

  async function handleDeleteKasbon(k: KasbonWithEmployee) {
    const nama = k.employees?.nama ?? '-'
    const nominal = Number(k.amount).toLocaleString('id-ID')
    if (!window.confirm(`Yakin hapus kasbon ${nama} sebesar Rp ${nominal}? Riwayat pembayaran & arus kas terkait juga akan dihapus.`)) {
      return
    }
    setDeletingId(k.id)
    try {
      const { data, error } = await supabase.rpc('delete_employee_kasbon', {
        p_kasbon_id: k.id,
      })
      if (error) {
        if (error.message.includes('delete_employee_kasbon')) {
          await supabase
            .from('cash_flows')
            .delete()
            .eq('reference_type', 'employee_kasbon')
            .eq('reference_id', k.id)
          const { error: delErr } = await supabase.from('employee_kasbon').delete().eq('id', k.id)
          if (delErr) throw delErr
        } else {
          throw error
        }
      } else {
        const res = data as { ok?: boolean; error?: string } | null
        if (!res?.ok) throw new Error(res?.error || 'Gagal menghapus kasbon')
      }
      await Promise.all([fetchKasbon(), fetchPayments()])
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Gagal menghapus kasbon')
    } finally {
      setDeletingId(null)
    }
  }

  const totalKasbon = list.reduce((s, k) => s + Number(k.amount), 0)
  const totalPaid = list.reduce((s, k) => s + Number(k.paid_amount ?? 0), 0)
  const totalRemaining = Math.max(0, totalKasbon - totalPaid)

  const byEmployee = list.reduce(
    (acc, k) => {
      const id = k.employee_id
      if (!acc[id]) acc[id] = { total: 0, paid: 0 }
      acc[id].total += Number(k.amount)
      acc[id].paid += Number(k.paid_amount ?? 0)
      return acc
    },
    {} as Record<string, { total: number; paid: number }>
  )

  if (!outletId)
    return (
      <div className="card">
        <p className="font-medium text-gray-900 dark:text-white">Outlet belum diatur</p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
          Super admin: pilih outlet di dropdown di header. Karyawan/manager: minta admin mengaitkan karyawan ke outlet di menu Karyawan → Edit.
        </p>
      </div>
    )

  if (loading) return <div>Memuat...</div>

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Kasbon Karyawan</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Pinjaman/uang muka gaji untuk karyawan. Dapat dibayar tunai, transfer, atau potong gaji.
            </p>
          </div>
          {canAdd && (
            <button type="button" className="btn-primary" onClick={() => setShowForm(true)}>
              Tambah Kasbon
            </button>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="card bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800">
            <p className="text-sm text-amber-800 dark:text-amber-200">Total Kasbon</p>
            <p className="text-xl font-bold text-amber-700 dark:text-amber-300">
              Rp {totalKasbon.toLocaleString('id-ID')}
            </p>
          </div>
          <div className="card bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800">
            <p className="text-sm text-emerald-800 dark:text-emerald-200">Sudah Dibayar</p>
            <p className="text-xl font-bold text-emerald-700 dark:text-emerald-300">
              Rp {totalPaid.toLocaleString('id-ID')}
            </p>
          </div>
          <div className="card bg-rose-50 dark:bg-rose-900/20 border-rose-200 dark:border-rose-800">
            <p className="text-sm text-rose-800 dark:text-rose-200">Sisa Belum Lunas</p>
            <p className="text-xl font-bold text-rose-700 dark:text-rose-300">
              Rp {totalRemaining.toLocaleString('id-ID')}
            </p>
          </div>
        </div>

        {list.length === 0 ? (
          <p className="mt-4 text-gray-500 dark:text-gray-400">Belum ada kasbon tercatat.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700">
                  <th className="text-left py-2 px-2">Tanggal</th>
                  <th className="text-left py-2 px-2">Karyawan</th>
                  <th className="text-right py-2 px-2">Nominal</th>
                  <th className="text-right py-2 px-2">Dibayar</th>
                  <th className="text-right py-2 px-2">Sisa</th>
                  <th className="text-center py-2 px-2">Status</th>
                  <th className="text-left py-2 px-2">Keterangan</th>
                  {canAdd && <th className="text-right py-2 px-2">Aksi</th>}
                </tr>
              </thead>
              <tbody>
                {list.map((k) => {
                  const amount = Number(k.amount)
                  const paid = Number(k.paid_amount ?? 0)
                  const remaining = Math.max(0, amount - paid)
                  const isLunas = remaining <= 0
                  const isPartial = !isLunas && paid > 0
                  return (
                    <tr
                      key={k.id}
                      className="border-b border-gray-100 dark:border-gray-800 hover:bg-gray-50/50 dark:hover:bg-gray-800/50"
                    >
                      <td className="py-3 px-2 text-gray-700 dark:text-gray-300">
                        {new Date(k.created_at).toLocaleDateString('id-ID')}
                      </td>
                      <td className="py-3 px-2 font-medium">{k.employees?.nama ?? '-'}</td>
                      <td className="py-3 px-2 text-right tabular-nums">Rp {amount.toLocaleString('id-ID')}</td>
                      <td className="py-3 px-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                        Rp {paid.toLocaleString('id-ID')}
                      </td>
                      <td className="py-3 px-2 text-right tabular-nums font-medium text-rose-600 dark:text-rose-400">
                        Rp {remaining.toLocaleString('id-ID')}
                      </td>
                      <td className="py-3 px-2 text-center">
                        {isLunas ? (
                          <span className="inline-block px-2 py-0.5 text-xs font-medium rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                            Lunas
                          </span>
                        ) : isPartial ? (
                          <span className="inline-block px-2 py-0.5 text-xs font-medium rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                            Dicicil
                          </span>
                        ) : (
                          <span className="inline-block px-2 py-0.5 text-xs font-medium rounded-full bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300">
                            Belum Lunas
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-2 text-gray-600 dark:text-gray-400">{k.notes ?? '-'}</td>
                      {canAdd && (
                        <td className="py-3 px-2 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            className="btn-secondary text-xs py-1 px-2.5"
                            onClick={() => openEditModal(k)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="text-xs py-1 px-2.5 rounded-lg border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50"
                            disabled={deletingId === k.id}
                            onClick={() => void handleDeleteKasbon(k)}
                          >
                            {deletingId === k.id ? '...' : 'Hapus'}
                          </button>
                          {!isLunas && (
                            <button
                              type="button"
                              className="btn-primary text-xs py-1 px-2.5"
                              onClick={() => openPayModal(k)}
                            >
                              Bayar
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {Object.keys(byEmployee).length > 0 && (
        <div className="card">
          <h3 className="font-semibold text-gray-900 dark:text-white">Rekap per Karyawan</h3>
          <div className="mt-3 space-y-2">
            {Object.entries(byEmployee).map(([empId, stat]) => {
              const emp = employees.find((e) => e.id === empId)
              const sisa = Math.max(0, stat.total - stat.paid)
              return (
                <div
                  key={empId}
                  className="flex flex-wrap justify-between items-center gap-2 py-2 border-b border-gray-100 dark:border-gray-800 last:border-0"
                >
                  <span className="font-medium">{emp?.nama ?? '-'}</span>
                  <div className="flex flex-wrap items-center gap-4 text-sm tabular-nums">
                    <span className="text-gray-600 dark:text-gray-400">
                      Total: Rp {stat.total.toLocaleString('id-ID')}
                    </span>
                    <span className="text-emerald-600 dark:text-emerald-400">
                      Dibayar: Rp {stat.paid.toLocaleString('id-ID')}
                    </span>
                    <span className={sisa > 0 ? 'font-semibold text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}>
                      Sisa: Rp {sisa.toLocaleString('id-ID')}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {payments.length > 0 && (
        <div className="card">
          <h3 className="font-semibold text-gray-900 dark:text-white">Riwayat Pembayaran Bon</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700">
                  <th className="text-left py-2 px-2">Tanggal</th>
                  <th className="text-left py-2 px-2">Karyawan</th>
                  <th className="text-left py-2 px-2">Metode</th>
                  <th className="text-right py-2 px-2">Nominal</th>
                  <th className="text-left py-2 px-2">Keterangan</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr
                    key={p.id}
                    className="border-b border-gray-100 dark:border-gray-800 hover:bg-gray-50/50 dark:hover:bg-gray-800/50"
                  >
                    <td className="py-2.5 px-2 text-gray-700 dark:text-gray-300">
                      {new Date(p.created_at).toLocaleString('id-ID', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </td>
                    <td className="py-2.5 px-2 font-medium">{p.employees?.nama ?? '-'}</td>
                    <td className="py-2.5 px-2 text-gray-700 dark:text-gray-300">
                      {PAYMENT_METHOD_LABELS[p.payment_method] ?? p.payment_method}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-medium">
                      Rp {Number(p.amount).toLocaleString('id-ID')}
                    </td>
                    <td className="py-2.5 px-2 text-gray-600 dark:text-gray-400">{p.notes ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showForm && (
        <div className="card max-w-md">
          <h3 className="font-semibold text-gray-900 dark:text-white">Tambah Kasbon</h3>
          <form onSubmit={handleSubmit} className="mt-4 space-y-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Karyawan *</label>
              <select
                value={form.employee_id}
                onChange={(e) => setForm((f) => ({ ...f, employee_id: e.target.value }))}
                className="input mt-1"
                required
              >
                <option value="">Pilih karyawan</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>{e.nama}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Nominal (Rp) *</label>
              <input
                type="text"
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value.replace(/\D/g, '') }))}
                className="input mt-1"
                placeholder="0"
                inputMode="numeric"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                Tanggal & Jam (Opsional / Backdate)
              </label>
              <input
                type="datetime-local"
                value={form.date}
                onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
                className="input mt-1"
              />
              <p className="text-xs text-gray-500 mt-0.5">Kosongkan untuk menggunakan waktu saat ini.</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Keterangan</label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                className="input mt-1"
                placeholder="Opsional"
              />
            </div>
            <div className="flex gap-2">
              <button type="submit" className="btn-primary" disabled={submitting}>
                {submitting ? 'Menyimpan...' : 'Simpan'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => { setShowForm(false); setForm({ employee_id: '', amount: '', notes: '', date: '' }); }}
              >
                Batal
              </button>
            </div>
          </form>
        </div>
      )}

      {editingKasbon && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="card w-full max-w-md bg-white dark:bg-gray-900">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Edit Kasbon Karyawan</h3>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Karyawan: <span className="font-medium text-gray-900 dark:text-white">{editingKasbon.employees?.nama ?? '-'}</span>
              {Number(editingKasbon.paid_amount ?? 0) > 0 && (
                <> · Sudah dibayar: Rp {Number(editingKasbon.paid_amount).toLocaleString('id-ID')}</>
              )}
            </p>
            <form onSubmit={handleEditSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Nominal (Rp) *</label>
                <input
                  type="text"
                  value={editForm.amount}
                  onChange={(e) => setEditForm((f) => ({ ...f, amount: e.target.value.replace(/\D/g, '') }))}
                  className="input mt-1"
                  placeholder="0"
                  inputMode="numeric"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Tanggal & Jam (Backdate)
                </label>
                <input
                  type="datetime-local"
                  value={editForm.date}
                  onChange={(e) => setEditForm((f) => ({ ...f, date: e.target.value }))}
                  className="input mt-1"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Keterangan</label>
                <input
                  type="text"
                  value={editForm.notes}
                  onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
                  className="input mt-1"
                  placeholder="Opsional"
                />
              </div>
              <div className="flex gap-2 pt-2">
                <button type="submit" className="btn-primary" disabled={editSubmitting}>
                  {editSubmitting ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setEditingKasbon(null)
                    setEditForm({ amount: '', notes: '', date: '' })
                  }}
                >
                  Batal
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {payingKasbon && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="card w-full max-w-md bg-white dark:bg-gray-900">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Pembayaran Bon Karyawan</h3>
            <div className="mt-2 rounded-lg bg-gray-50 dark:bg-gray-800 p-3 text-sm space-y-1">
              <div className="flex justify-between">
                <span className="text-gray-600 dark:text-gray-400">Karyawan</span>
                <span className="font-medium text-gray-900 dark:text-white">
                  {payingKasbon.employees?.nama ?? '-'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600 dark:text-gray-400">Total Bon</span>
                <span className="tabular-nums">Rp {Number(payingKasbon.amount).toLocaleString('id-ID')}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600 dark:text-gray-400">Sudah Dibayar</span>
                <span className="tabular-nums text-emerald-600 dark:text-emerald-400">
                  Rp {Number(payingKasbon.paid_amount ?? 0).toLocaleString('id-ID')}
                </span>
              </div>
              <div className="flex justify-between border-t border-gray-200 dark:border-gray-700 pt-1 font-semibold">
                <span>Sisa Bon</span>
                <span className="tabular-nums text-rose-600 dark:text-rose-400">
                  Rp {Math.max(0, Number(payingKasbon.amount) - Number(payingKasbon.paid_amount ?? 0)).toLocaleString('id-ID')}
                </span>
              </div>
            </div>

            <form onSubmit={handlePaySubmit} className="mt-4 space-y-3">
              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                    Nominal Bayar (Rp) *
                  </label>
                  <button
                    type="button"
                    className="text-xs text-primary-600 hover:underline dark:text-primary-400"
                    onClick={() => {
                      const rem = Math.max(0, Number(payingKasbon.amount) - Number(payingKasbon.paid_amount ?? 0))
                      setPayForm((f) => ({ ...f, amount: String(rem) }))
                    }}
                  >
                    Lunasi Semua
                  </button>
                </div>
                <input
                  type="text"
                  value={payForm.amount}
                  onChange={(e) => setPayForm((f) => ({ ...f, amount: e.target.value.replace(/\D/g, '') }))}
                  className="input mt-1"
                  placeholder="0"
                  inputMode="numeric"
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Metode Pembayaran *
                </label>
                <select
                  value={payForm.payment_method}
                  onChange={(e) =>
                    setPayForm((f) => ({ ...f, payment_method: e.target.value as KasbonPaymentMethod }))
                  }
                  className="input mt-1"
                >
                  <option value="tunai">Tunai (Catat Kas Masuk)</option>
                  <option value="transfer">Transfer (Catat Kas Masuk)</option>
                  <option value="potong_gaji">Potong Gaji</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Tanggal Bayar (Opsional / Backdate)
                </label>
                <input
                  type="datetime-local"
                  value={payForm.date}
                  onChange={(e) => setPayForm((f) => ({ ...f, date: e.target.value }))}
                  className="input mt-1"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Keterangan</label>
                <input
                  type="text"
                  value={payForm.notes}
                  onChange={(e) => setPayForm((f) => ({ ...f, notes: e.target.value }))}
                  className="input mt-1"
                  placeholder="Opsional (misal: Cicilan ke-1)"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button type="submit" className="btn-primary" disabled={paySubmitting}>
                  {paySubmitting ? 'Memproses...' : 'Bayar Bon'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setPayingKasbon(null)
                    setPayForm({ amount: '', payment_method: 'tunai', notes: '', date: '' })
                  }}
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
