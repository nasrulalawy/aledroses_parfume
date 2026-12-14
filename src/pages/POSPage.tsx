import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { useAuthContext } from '@/contexts/AuthContext'
import { useOutlet } from '@/contexts/OutletContext'
import { usePOSStore } from '@/stores/posStore'
import type { Product, Category, Employee } from '@/types/database'

export function POSPage() {
  const { profile } = useAuthContext()
  const { outletId, outlet } = useOutlet()
  const { cart, globalDiscount, taxRate, addItem, removeItem, updateQty, setGlobalDiscount, setTaxRate, clearCart, getItemsSubtotal, getSubtotal, getTotal } = usePOSStore()
  const [products, setProducts] = useState<Product[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [barbers, setBarbers] = useState<Employee[]>([])
  const [staffForTip, setStaffForTip] = useState<Employee[]>([])
  const [outletEmployees, setOutletEmployees] = useState<Employee[]>([])
  const [selectedBarberId, setSelectedBarberId] = useState<string>('')
  const [filterCat, setFilterCat] = useState<string>('')
  const [search, setSearch] = useState('')
  const [payModal, setPayModal] = useState(false)
  const [cashReceived, setCashReceived] = useState('')
  const [amountPaid, setAmountPaid] = useState('')
  const [qrisAmount, setQrisAmount] = useState('')
  const [tipInput, setTipInput] = useState('')
  const [tipRecipientId, setTipRecipientId] = useState('')
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'transfer' | 'qris' | 'qris_cash'>('cash')
  const [isBackdate, setIsBackdate] = useState(false)
  const [backdateDatetime, setBackdateDatetime] = useState('')
  const [adminEmployeeId, setAdminEmployeeId] = useState('')
  const [processing, setProcessing] = useState(false)
  const [currentShiftId, setCurrentShiftId] = useState<string | null>(null)

  const isSuperAdmin = profile?.role === 'super_admin'
  const isBarbershop = outlet?.outlet_type === 'barbershop'

  useEffect(() => {
    if (!outletId) return
    supabase.from('categories').select('*').eq('outlet_id', outletId).order('name').then(({ data }) => setCategories((data as Category[]) ?? []))
    supabase.from('products').select('*').eq('outlet_id', outletId).eq('is_active', true).order('name').then(({ data }) => setProducts((data as Product[]) ?? []))
    supabase.from('employees').select('*').eq('outlet_id', outletId).eq('is_active', true).order('nama').then(({ data }) => {
      const emps = (data as Employee[]) ?? []
      setOutletEmployees(emps)
      if (!isBarbershop) setStaffForTip(emps)
      setAdminEmployeeId((prev) => prev || profile?.employee_id || emps[0]?.id || '')
    })
    if (isBarbershop) {
      supabase.from('employees').select('*').eq('outlet_id', outletId).eq('employee_type', 'barber').eq('is_active', true).order('nama').then(({ data }) => {
        setBarbers((data as Employee[]) ?? [])
        setStaffForTip((data as Employee[]) ?? [])
      })
    } else {
      setBarbers([])
      setSelectedBarberId('')
    }
    if (profile?.employee_id) {
      const today = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`
      supabase.from('shifts').select('id').eq('employee_id', profile.employee_id).eq('date', today).eq('status', 'open').maybeSingle().then(({ data }) => setCurrentShiftId(data?.id ?? null))
    }
  }, [outletId, profile?.employee_id, isBarbershop])

  const filtered = products.filter((p) => (filterCat ? p.category_id === filterCat : true) && (search ? p.name.toLowerCase().includes(search.toLowerCase()) || p.sku.toLowerCase().includes(search.toLowerCase()) : true))

  async function generateTransactionNumber(): Promise<string> {
    try {
      const { data, error } = await supabase.rpc('next_transaction_number')
      if (!error && data && typeof data === 'string') return data
    } catch {
      // ignore and fallback below
    }
    const res = await supabase.from('transactions').select('transaction_number').order('created_at', { ascending: false }).limit(1).maybeSingle()
    const last = (res.data as { transaction_number?: string } | null)?.transaction_number
    const num = last ? parseInt(last.replace(/\D/g, ''), 10) + 1 : 1
    return `TRX-${String(num).padStart(6, '0')}`
  }

  const hasOpenShift = !!currentShiftId
  const mustHaveShift = !!profile?.employee_id && !isSuperAdmin
  const canTransact = isSuperAdmin || !mustHaveShift || hasOpenShift

  async function handlePayment() {
    const effectiveEmployeeId = isSuperAdmin
      ? adminEmployeeId || profile?.employee_id || ''
      : profile?.employee_id || ''

    if (!effectiveEmployeeId) {
      alert(isSuperAdmin ? 'Pilih karyawan/kasir untuk mencatat transaksi.' : 'Anda belum terhubung ke data karyawan. Hubungi admin.')
      return
    }
    if (!isSuperAdmin && !currentShiftId) {
      alert('Buka shift terlebih dahulu di menu Shift sebelum melakukan transaksi.')
      return
    }
    if (isSuperAdmin && isBackdate && !backdateDatetime) {
      alert('Pilih tanggal & jam transaksi backdate.')
      return
    }
    const customCreatedAt =
      isSuperAdmin && isBackdate && backdateDatetime
        ? new Date(backdateDatetime).toISOString()
        : undefined
    const effectiveShiftId = isSuperAdmin && isBackdate ? null : currentShiftId
    const total = getTotal()
    if (total <= 0 || cart.length === 0) {
      alert('Keranjang kosong.')
      return
    }
    if (paymentMethod === 'cash' && (Number(cashReceived) || 0) < total) {
      alert('Uang diterima kurang dari total.')
      return
    }
    if (isBarbershop && !selectedBarberId) {
      alert('Pilih barber terlebih dahulu.')
      return
    }
    const tipAmt =
      paymentMethod === 'cash'
        ? 0
        : paymentMethod === 'qris_cash'
        ? Math.max(0, Number(tipInput) || 0)
        : Math.max(0, (Number(amountPaid) || total + (Number(tipInput) || 0)) - total)

    if (tipAmt > 0 && !tipRecipientId) {
      alert('Pilih penerima tip (kelebihan pembayaran akan diambil sebagai cash oleh capster/staff).')
      return
    }

    const grandTotal = total + tipAmt
    const qrisVal = paymentMethod === 'qris_cash' ? Math.max(0, Number(qrisAmount) || 0) : 0
    const cashPortion = paymentMethod === 'qris_cash' ? Math.max(0, grandTotal - qrisVal) : 0
    const splitCashReceived =
      paymentMethod === 'qris_cash'
        ? cashReceived.trim() === ''
          ? cashPortion
          : Number(cashReceived) || 0
        : 0

    if (paymentMethod === 'qris_cash') {
      if (qrisVal <= 0) {
        alert('Masukkan nominal pembayaran QRIS.')
        return
      }
      if (qrisVal >= grandTotal) {
        alert('Nominal QRIS sudah mencakup seluruh total. Gunakan metode QRIS saja.')
        return
      }
      if (splitCashReceived < cashPortion) {
        alert('Uang tunai diterima kurang dari sisa pembayaran tunai.')
        return
      }
    }

    setProcessing(true)
    const transactionNumber = await generateTransactionNumber()
    const itemsSubtotal = getItemsSubtotal()
    const afterDiscount = getSubtotal()
    const tax = (afterDiscount * taxRate) / 100
    const cashVal =
      paymentMethod === 'cash'
        ? Number(cashReceived)
        : paymentMethod === 'qris_cash'
        ? splitCashReceived
        : null
    const changeVal =
      paymentMethod === 'cash' && cashVal !== null
        ? cashVal - total
        : paymentMethod === 'qris_cash'
        ? splitCashReceived - cashPortion
        : null
    const amountPaidVal =
      paymentMethod === 'cash'
        ? null
        : paymentMethod === 'qris_cash'
        ? grandTotal
        : Number(amountPaid) || total + tipAmt
    const tipAmountVal = tipAmt
    const tipRecipientVal = tipAmountVal > 0 && tipRecipientId ? tipRecipientId : null

    if (!outletId) {
      alert('Outlet tidak tersedia.')
      setProcessing(false)
      return
    }

    try {
      // 1. Simpan transaksi
      const baseTxnPayload = {
        outlet_id: outletId,
        transaction_number: transactionNumber,
        employee_id: effectiveEmployeeId,
        barber_id: isBarbershop ? selectedBarberId : null,
        shift_id: effectiveShiftId,
        subtotal: itemsSubtotal,
        discount: globalDiscount,
        tax,
        total,
        payment_method: paymentMethod,
        cash_received: cashVal,
        change: changeVal,
        amount_paid: amountPaidVal,
        tip_amount: tipAmountVal,
        tip_recipient_employee_id: tipRecipientVal,
        status: 'completed',
        ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
      }

      let { data: txn, error: txnErr } = await supabase
        .from('transactions')
        .insert({
          ...baseTxnPayload,
          ...(paymentMethod === 'qris_cash' ? { qris_amount: qrisVal, cash_amount: cashPortion } : {}),
        })
        .select('id')
        .single()

      if (txnErr && (txnErr.message.includes('amount_paid') || txnErr.message.includes('tip_amount') || txnErr.message.includes('tip_recipient_employee_id'))) {
        const fallbackPayload = {
          outlet_id: outletId,
          transaction_number: transactionNumber,
          employee_id: effectiveEmployeeId,
          barber_id: isBarbershop ? selectedBarberId : null,
          shift_id: effectiveShiftId,
          subtotal: itemsSubtotal,
          discount: globalDiscount,
          tax,
          total,
          payment_method: paymentMethod,
          cash_received: cashVal,
          change: changeVal,
          status: 'completed',
          ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
        }
        const retry = await supabase.from('transactions').insert(fallbackPayload).select('id').single()
        txn = retry.data
        txnErr = retry.error
      }

      if (txnErr) {
        throw new Error(`1. Simpan transaksi: ${txnErr.message}`)
      }
      if (!txn) {
        throw new Error('1. Simpan transaksi: tidak dapat ID transaksi')
      }

      // 2. Simpan item transaksi
      const items = cart.map((c) => ({
        transaction_id: txn.id,
        product_id: c.product.id,
        qty: c.qty,
        unit_price: c.unit_price,
        discount: c.discount,
        total: c.qty * c.unit_price - c.discount,
      }))
      const { error: itemsErr } = await supabase.from('transaction_items').insert(items)
      if (itemsErr) {
        throw new Error(`2. Simpan item transaksi: ${itemsErr.message}`)
      }

      // 3. Catat arus kas (penjualan + tip jika ada)
      if (paymentMethod === 'cash' || paymentMethod === 'transfer' || paymentMethod === 'qris' || paymentMethod === 'qris_cash') {
        const { error: cashErr } = await supabase.from('cash_flows').insert({
          outlet_id: outletId,
          shift_id: effectiveShiftId,
          type: 'in',
          category: 'penjualan',
          amount: total,
          description: `Penjualan ${transactionNumber}${isBackdate ? ' (Backdate)' : ''}`,
          reference_type: 'transaction',
          reference_id: txn.id,
          ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
        })
        if (cashErr) {
          throw new Error(`3. Catat arus kas: ${cashErr.message}. Pastikan karyawan punya Outlet (menu Karyawan → Edit → Outlet).`)
        }
        if (tipAmountVal > 0 && tipRecipientVal) {
          const tipRecipient = staffForTip.find((e) => e.id === tipRecipientVal)
          const tipPayload = {
            outlet_id: outletId,
            shift_id: effectiveShiftId,
            type: 'out' as const,
            category: 'tip' as const,
            amount: tipAmountVal,
            description: `Tip - ${transactionNumber} - ${tipRecipient?.nama ?? '-'}`,
            reference_type: 'transaction',
            reference_id: txn.id,
            ...(customCreatedAt ? { created_at: customCreatedAt } : {}),
          }
          let { error: tipErr } = await supabase.from('cash_flows').insert({
            ...tipPayload,
            employee_id: tipRecipientVal,
          })
          if (tipErr && tipErr.message.includes('employee_id')) {
            const retryTip = await supabase.from('cash_flows').insert(tipPayload)
            tipErr = retryTip.error
          }
          if (tipErr) throw new Error(`3b. Catat tip: ${tipErr.message}`)
        }
      }

      // 4. Kurangi stok produk (hanya barang; produk jasa tidak punya stok)
      for (const c of cart) {
        if (c.product.is_service) continue
        const { error: stockErr } = await supabase.rpc('decrement_stock', {
          p_id: c.product.id,
          q: c.qty,
        })
        if (stockErr) {
          throw new Error(`4. Update stok (${c.product.name}): ${stockErr.message}`)
        }
      }

      clearCart()
      setPayModal(false)
      setCashReceived('')
      if (isBarbershop) setSelectedBarberId('')
      setAmountPaid('')
      setQrisAmount('')
      setTipInput('')
      setTipRecipientId('')
      setIsBackdate(false)
      setBackdateDatetime('')
      alert(`Transaksi ${transactionNumber} berhasil.`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Gagal menyimpan transaksi'
      alert(msg)
    } finally {
      setProcessing(false)
    }
  }

  const total = getTotal()
  const activeTip =
    paymentMethod === 'cash'
      ? 0
      : paymentMethod === 'qris_cash'
      ? Math.max(0, Number(tipInput) || 0)
      : Math.max(0, (Number(amountPaid) || total + (Number(tipInput) || 0)) - total)
  const grandTotalWithTip = total + activeTip
  const splitCashPortion = Math.max(0, grandTotalWithTip - (Number(qrisAmount) || 0))
  const change =
    paymentMethod === 'cash' && Number(cashReceived) >= total
      ? Number(cashReceived) - total
      : paymentMethod === 'qris_cash' && cashReceived.trim() !== '' && Number(cashReceived) >= splitCashPortion
      ? Number(cashReceived) - splitCashPortion
      : 0

  function applyQuickTip(addVal: number) {
    const nextTip = addVal === 0 ? 0 : (Number(tipInput) || 0) + addVal
    setTipInput(nextTip > 0 ? String(nextTip) : '')
    if (paymentMethod === 'qris' || paymentMethod === 'transfer') {
      setAmountPaid(nextTip > 0 ? String(total + nextTip) : '')
    }
    if (nextTip === 0) setTipRecipientId('')
  }

  if (!outletId) return (
    <div className="card">
      <p className="font-medium text-gray-900 dark:text-white">Outlet belum diatur</p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
        Untuk kasir/karyawan: outlet di-set oleh admin/manager di menu <strong>Karyawan</strong> → Edit data Anda → isi <strong>Outlet</strong>. Untuk super admin: pilih outlet di dropdown di header.
      </p>
    </div>
  )

  return (
    <div>
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">POS</h1>
      {mustHaveShift && !hasOpenShift && (
        <div className="mt-4 p-4 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800">
          <p className="font-medium text-amber-800 dark:text-amber-200">Shift belum dibuka</p>
          <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
            Anda harus buka shift terlebih dahulu sebelum bisa melakukan transaksi. Buka menu <Link to="/shifts" className="underline font-medium">Shift</Link> → klik <strong>Buka Shift</strong> → isi modal kasir lalu simpan.
          </p>
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-4">
        <div className="lg:col-span-2 card">
          <div className="flex gap-2 flex-wrap mb-4">
            <input
              type="text"
              placeholder="Cari produk..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="input flex-1 min-w-[200px]"
            />
            <select value={filterCat} onChange={(e) => setFilterCat(e.target.value)} className="input w-40">
              <option value="">Semua kategori</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-[60vh] overflow-y-auto">
            {filtered.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => addItem(p)}
                className="card text-left hover:ring-2 hover:ring-primary-500"
              >
                <p className="font-medium truncate">{p.name}</p>
                <p className="text-sm text-gray-600">Rp {Number(p.price).toLocaleString('id-ID')}</p>
                <p className="text-xs text-gray-500">Stok: {p.stock}</p>
              </button>
            ))}
          </div>
        </div>
        <div className="card">
          {isBarbershop && (
            <div className="mb-4">
              <label className="block text-sm font-medium mb-1">Barber <span className="text-red-600">*</span></label>
              <select
                value={selectedBarberId}
                onChange={(e) => setSelectedBarberId(e.target.value)}
                className="input w-full"
                required
              >
                <option value="">Pilih barber</option>
                {barbers.map((b) => (
                  <option key={b.id} value={b.id}>{b.nama}</option>
                ))}
              </select>
              {barbers.length === 0 && <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">Belum ada barber. Tambah di menu Karyawan → Tipe: Barber.</p>}
            </div>
          )}
          <h3 className="font-semibold mb-2">Keranjang</h3>
          <div className="space-y-2 max-h-[300px] overflow-y-auto">
            {cart.map((c) => (
              <div key={c.product.id} className="flex justify-between items-center text-sm border-b pb-2">
                <div>
                  <p className="font-medium">{c.product.name}</p>
                  <p>Rp {Number(c.unit_price).toLocaleString('id-ID')} x {c.qty}</p>
                </div>
                <div className="flex items-center gap-1">
                  <button type="button" className="w-7 h-7 rounded bg-gray-200 hover:bg-gray-300" onClick={() => updateQty(c.product.id, c.qty - 1)}>-</button>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={c.qty}
                    onChange={(e) => updateQty(c.product.id, Number(e.target.value) || 0)}
                    className="input w-16 text-center"
                    inputMode="numeric"
                  />
                  <button type="button" className="w-7 h-7 rounded bg-gray-200 hover:bg-gray-300" onClick={() => updateQty(c.product.id, c.qty + 1)}>+</button>
                  <button type="button" className="text-red-600 ml-1" onClick={() => removeItem(c.product.id)}>Hapus</button>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 space-y-2">
            <div className="flex justify-between">
              <span>Diskon global</span>
              <input type="number" min={0} value={globalDiscount} onChange={(e) => setGlobalDiscount(Number(e.target.value) || 0)} className="input w-24 text-right" />
            </div>
            <div className="flex justify-between">
              <span>Pajak (%)</span>
              <input type="number" min={0} step={0.1} value={taxRate} onChange={(e) => setTaxRate(Number(e.target.value) || 0)} className="input w-24 text-right" />
            </div>
            <div className="text-lg font-bold flex justify-between pt-2 border-t">
              <span>Total</span>
              <span>Rp {total.toLocaleString('id-ID')}</span>
            </div>
          </div>
          <button
            type="button"
            className="btn-primary w-full mt-4 disabled:opacity-50 disabled:cursor-not-allowed"
            onClick={() => setPayModal(true)}
            disabled={cart.length === 0 || !canTransact || (isBarbershop && !selectedBarberId)}
            title={!canTransact ? 'Buka shift terlebih dahulu' : isBarbershop && !selectedBarberId ? 'Pilih barber terlebih dahulu' : undefined}
          >
            {!canTransact ? 'Buka shift dulu' : isBarbershop && !selectedBarberId ? 'Pilih barber' : 'Bayar'}
          </button>
        </div>
      </div>

      {payModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="card max-w-md w-full max-h-[90vh] overflow-y-auto">
            <h3 className="font-semibold text-lg">Pembayaran</h3>
            {isSuperAdmin && (
              <div className="mt-3 p-3 rounded-lg bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 space-y-2">
                <label className="flex items-center gap-2 text-sm font-medium text-indigo-900 dark:text-indigo-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isBackdate}
                    onChange={(e) => setIsBackdate(e.target.checked)}
                    className="rounded border-indigo-300"
                  />
                  Input Transaksi Backdate (Admin)
                </label>
                {isBackdate && (
                  <div>
                    <label className="block text-xs text-indigo-800 dark:text-indigo-300">Tanggal & Jam Transaksi *</label>
                    <input
                      type="datetime-local"
                      value={backdateDatetime}
                      onChange={(e) => setBackdateDatetime(e.target.value)}
                      className="input mt-1 text-sm"
                      required
                    />
                  </div>
                )}
                <div>
                  <label className="block text-xs text-indigo-800 dark:text-indigo-300">Kasir / Pencatat *</label>
                  <select
                    value={adminEmployeeId}
                    onChange={(e) => setAdminEmployeeId(e.target.value)}
                    className="input mt-1 text-sm"
                    required
                  >
                    <option value="">Pilih karyawan</option>
                    {outletEmployees.map((emp) => (
                      <option key={emp.id} value={emp.id}>{emp.nama}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            <div className="mt-2">
              <label className="block text-sm">Metode</label>
              <select
                value={paymentMethod}
                onChange={(e) => {
                  setPaymentMethod(e.target.value as 'cash' | 'transfer' | 'qris' | 'qris_cash')
                  setCashReceived('')
                  setAmountPaid('')
                  setQrisAmount('')
                  setTipInput('')
                  setTipRecipientId('')
                }}
                className="input"
              >
                <option value="cash">Tunai</option>
                <option value="transfer">Transfer</option>
                <option value="qris">QRIS</option>
                <option value="qris_cash">Split: QRIS + Tunai</option>
              </select>
            </div>

            {paymentMethod === 'cash' && (
              <>
                <div className="mt-3">
                  <label className="block text-sm">Uang diterima</label>
                  <input type="number" min={0} value={cashReceived} onChange={(e) => setCashReceived(e.target.value)} className="input" />
                </div>
                {Number(cashReceived) >= total && <p className="mt-2 text-green-600">Kembalian: Rp {change.toLocaleString('id-ID')}</p>}
              </>
            )}

            {(paymentMethod === 'transfer' || paymentMethod === 'qris') && (
              <>
                <div className="mt-3">
                  <label className="block text-sm">Total dibayar pelanggan (Rp)</label>
                  <input
                    type="number"
                    min={0}
                    value={amountPaid}
                    onChange={(e) => {
                      const val = e.target.value
                      setAmountPaid(val)
                      const num = Number(val)
                      if (val && num > total) {
                        setTipInput(String(num - total))
                      } else {
                        setTipInput('')
                        setTipRecipientId('')
                      }
                    }}
                    className="input"
                    placeholder={String(total)}
                  />
                  <p className="text-xs text-gray-500 mt-0.5">Kosongkan = pas sebesar total. Atau tambah tip di bawah.</p>
                </div>
              </>
            )}

            {paymentMethod === 'qris_cash' && (
              <div className="mt-3 space-y-3 rounded-lg border border-gray-200 dark:border-gray-700 p-3 bg-gray-50/70 dark:bg-gray-800/40">
                <div>
                  <div className="flex items-center justify-between">
                    <label className="block text-sm font-medium">Bayar via QRIS (Rp) *</label>
                    <button
                      type="button"
                      className="text-xs text-primary-600 hover:underline dark:text-primary-400"
                      onClick={() => setQrisAmount(String(Math.round(grandTotalWithTip / 2)))}
                    >
                      Setengah (50%)
                    </button>
                  </div>
                  <input
                    type="number"
                    min={0}
                    max={grandTotalWithTip}
                    value={qrisAmount}
                    onChange={(e) => setQrisAmount(e.target.value)}
                    className="input mt-1"
                    placeholder="Contoh: 50000"
                  />
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600 dark:text-gray-400">Sisa Bayar Tunai</span>
                  <span className="font-semibold text-gray-900 dark:text-white tabular-nums">
                    Rp {splitCashPortion.toLocaleString('id-ID')}
                  </span>
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label className="block text-sm">Uang Tunai Diterima (Rp)</label>
                    <button
                      type="button"
                      className="text-xs text-primary-600 hover:underline dark:text-primary-400"
                      onClick={() => setCashReceived(String(splitCashPortion))}
                    >
                      Uang Pas
                    </button>
                  </div>
                  <input
                    type="number"
                    min={0}
                    value={cashReceived}
                    onChange={(e) => setCashReceived(e.target.value)}
                    className="input mt-1"
                    placeholder={String(splitCashPortion)}
                  />
                  <p className="text-xs text-gray-500 mt-0.5">Kosongkan jika uang tunai pas sebesar Rp {splitCashPortion.toLocaleString('id-ID')}.</p>
                </div>
                {cashReceived.trim() !== '' && Number(cashReceived) >= splitCashPortion && (
                  <p className="text-sm text-green-600 font-medium">Kembalian Tunai: Rp {change.toLocaleString('id-ID')}</p>
                )}
              </div>
            )}

            {paymentMethod !== 'cash' && (
              <div className="mt-3 p-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-sm font-medium text-amber-900 dark:text-amber-200">Add Tip (Opsional)</label>
                  {activeTip > 0 && (
                    <button
                      type="button"
                      className="text-xs text-amber-700 hover:underline dark:text-amber-300"
                      onClick={() => applyQuickTip(0)}
                    >
                      Hapus Tip
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[5000, 10000, 20000, 50000].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      className="px-2 py-1 text-xs rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-gray-800 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40"
                      onClick={() => applyQuickTip(amt)}
                    >
                      +Rp {amt.toLocaleString('id-ID')}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min={0}
                  value={tipInput}
                  onChange={(e) => {
                    const val = e.target.value
                    setTipInput(val)
                    const num = Math.max(0, Number(val) || 0)
                    if (paymentMethod === 'qris' || paymentMethod === 'transfer') {
                      setAmountPaid(num > 0 ? String(total + num) : '')
                    }
                    if (num === 0) setTipRecipientId('')
                  }}
                  className="input text-sm"
                  placeholder="Nominal tip (Rp), misal 10000"
                />
                {activeTip > 0 && (
                  <div>
                    <label className="block text-xs font-medium text-amber-900 dark:text-amber-200">
                      Penerima tip (cash dari kas) *
                    </label>
                    <select value={tipRecipientId} onChange={(e) => setTipRecipientId(e.target.value)} className="input mt-1 text-sm" required>
                      <option value="">Pilih capster/staff</option>
                      {staffForTip.map((e) => (
                        <option key={e.id} value={e.id}>{e.nama}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            <div className="mt-3 pt-2 border-t border-gray-200 dark:border-gray-700 space-y-1 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-600 dark:text-gray-400">Total Belanja</span>
                <span className="font-medium">Rp {total.toLocaleString('id-ID')}</span>
              </div>
              {activeTip > 0 && (
                <div className="flex justify-between text-amber-700 dark:text-amber-300">
                  <span>Tip</span>
                  <span className="font-medium">Rp {activeTip.toLocaleString('id-ID')}</span>
                </div>
              )}
              <div className="flex justify-between text-base font-bold">
                <span>Total Dibayar</span>
                <span>Rp {grandTotalWithTip.toLocaleString('id-ID')}</span>
              </div>
            </div>

            <div className="flex gap-2 mt-4">
              <button
                type="button"
                className="btn-secondary flex-1"
                onClick={() => {
                  setPayModal(false)
                  setCashReceived('')
                  setAmountPaid('')
                  setQrisAmount('')
                  setTipInput('')
                  setTipRecipientId('')
                  setIsBackdate(false)
                  setBackdateDatetime('')
                }}
              >
                Batal
              </button>
              <button type="button" className="btn-primary flex-1" onClick={handlePayment} disabled={processing}>
                {processing ? 'Menyimpan...' : 'Selesai'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
