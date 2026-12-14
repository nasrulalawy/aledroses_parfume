import { Fragment, useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuthContext } from '@/contexts/AuthContext'
import { useOutlet } from '@/contexts/OutletContext'
import { ConfirmDialog } from '@/components/ConfirmDialog'

type ReportPeriod = 'day' | 'month' | 'year'

const PAYMENT_METHODS: { value: '' | 'cash' | 'transfer' | 'qris' | 'qris_cash' | 'other'; label: string }[] = [
  { value: '', label: 'Semua metode' },
  { value: 'cash', label: 'Tunai' },
  { value: 'transfer', label: 'Transfer' },
  { value: 'qris', label: 'QRIS' },
  { value: 'qris_cash', label: 'QRIS + Tunai' },
  { value: 'other', label: 'Lainnya' },
]

type TxnItemRow = {
  product_id: string
  qty: number
  unit_price: number
  discount: number
  total: number
  products?: { id: string; name: string; sku: string; category_id: string; cost: number | null; is_service?: boolean } | null
}

type TxnRow = {
  id: string
  transaction_number: string
  created_at: string
  payment_method: 'cash' | 'transfer' | 'qris' | 'qris_cash' | 'other'
  subtotal: number
  discount: number
  tax: number
  total: number
  cash_received: number | null
  change: number | null
  amount_paid?: number | null
  qris_amount?: number
  cash_amount?: number
  tip_amount?: number
  tip_recipient_employee_id?: string | null
  barber_id: string | null
  employees?: { nama: string } | null
  tip_recipient?: { nama: string } | null
  transaction_items?: TxnItemRow[] | null
}

type CategoryOption = { id: string; name: string }
type ProductOption = { id: string; name: string; sku: string; category_id: string }
type BarberOption = { id: string; nama: string; profit_share_percent?: number | null }

type ShiftSummaryRow = {
  id: string
  date: string
  open_cash: number
  close_cash: number | null
  expected_cash: number | null
  discrepancy: number | null
  opened_at: string
  closed_at: string | null
  status: 'open' | 'closed'
  employees?: { nama: string } | null
}

type CashFlowSummaryRow = {
  id: string
  type: 'in' | 'out'
  category: string
  amount: number
  description: string | null
  created_at: string
}

const CASH_FLOW_CATEGORY_LABELS: Record<string, string> = {
  penjualan: 'Penjualan',
  modal_awal: 'Modal Awal',
  pembelian: 'Pembelian / Kulakan',
  gaji: 'Beban Gaji',
  operasional: 'Beban Operasional',
  kasbon_karyawan: 'Kasbon Karyawan',
  tip: 'Tip Karyawan/Barber',
  tarik_tunai: 'Tarik Tunai',
  lainnya: 'Lainnya',
}

export function ReportsPage() {
  const { profile } = useAuthContext()
  const { outletId, outlet, isSuperAdmin } = useOutlet()
  const isKasir = profile?.role === 'karyawan'
  const isBarbershop = outlet?.outlet_type === 'barbershop'
  const [period, setPeriod] = useState<ReportPeriod>('day')
  function todayLocal() {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const [date, setDate] = useState(() => todayLocal())
  const [month, setMonth] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
  const [year, setYear] = useState(new Date().getFullYear().toString())
  const [loading, setLoading] = useState(true)
  const [txns, setTxns] = useState<TxnRow[]>([])
  const [shifts, setShifts] = useState<ShiftSummaryRow[]>([])
  const [cashFlows, setCashFlows] = useState<CashFlowSummaryRow[]>([])
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [categories, setCategories] = useState<CategoryOption[]>([])
  const [products, setProducts] = useState<ProductOption[]>([])
  const [barbers, setBarbers] = useState<BarberOption[]>([])
  const [filterCategoryId, setFilterCategoryId] = useState('')
  const [filterProductId, setFilterProductId] = useState('')
  const [filterBarberId, setFilterBarberId] = useState('')
  const [filterPaymentMethod, setFilterPaymentMethod] = useState<'' | 'cash' | 'transfer' | 'qris' | 'qris_cash' | 'other'>('')
  const [deleteTarget, setDeleteTarget] = useState<TxnRow | null>(null)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const canDeleteTxn = profile?.role === 'super_admin' || profile?.role === 'manager' || profile?.role === 'karyawan'

  useEffect(() => {
    if (!outletId) return
    supabase
      .from('categories')
      .select('id, name')
      .eq('outlet_id', outletId)
      .order('name')
      .then(({ data }) => setCategories((data as CategoryOption[]) ?? []))
    supabase
      .from('products')
      .select('id, name, sku, category_id')
      .eq('outlet_id', outletId)
      .order('name')
      .then(({ data }) => setProducts((data as ProductOption[]) ?? []))
    if (isBarbershop) {
      supabase
        .from('employees')
        .select('id, nama, profit_share_percent')
        .eq('outlet_id', outletId)
        .eq('employee_type', 'barber')
        .eq('is_active', true)
        .order('nama')
        .then(({ data }) => setBarbers((data as BarberOption[]) ?? []))
    } else {
      setBarbers([])
      setFilterBarberId('')
    }
  }, [outletId, isBarbershop])

  useEffect(() => {
    if (!outletId) return
    const p = isKasir ? 'day' : period
    if (p === 'day') fetchDaily()
    else if (p === 'month') fetchMonthly()
    else fetchYearly()
  }, [outletId, period, date, month, year, filterPaymentMethod, isKasir])

  /** Select lengkap (termasuk amount_paid, tip). Gagal jika kolom belum ada di DB. */
  function txnSelect() {
    return 'id, transaction_number, created_at, payment_method, subtotal, discount, tax, total, cash_received, change, amount_paid, qris_amount, cash_amount, tip_amount, tip_recipient_employee_id, barber_id, employees!transactions_employee_id_fkey(nama), tip_recipient:employees!transactions_tip_recipient_employee_id_fkey(nama), transaction_items(product_id, qty, unit_price, discount, total, products(id, name, sku, category_id, cost, is_service))'
  }

  /** Select tanpa kolom tip/amount_paid — dipakai fallback jika schema belum punya kolom tersebut. */
  function txnSelectMinimal() {
    return 'id, transaction_number, created_at, payment_method, subtotal, discount, tax, total, cash_received, change, barber_id, employees!transactions_employee_id_fkey(nama), transaction_items(product_id, qty, unit_price, discount, total, products(id, name, sku, category_id, cost, is_service))'
  }

  async function fetchAccountingExtras(start: string, end: string, shiftDate?: string) {
    if (!outletId) return
    const cfPromise = supabase
      .from('cash_flows')
      .select('id, type, category, amount, description, created_at')
      .eq('outlet_id', outletId)
      .gte('created_at', start)
      .lte('created_at', end)
      .order('created_at', { ascending: true })
      .limit(5000)

    const shiftPromise = shiftDate
      ? supabase
          .from('shifts')
          .select('id, date, open_cash, close_cash, expected_cash, discrepancy, opened_at, closed_at, status, employees(nama)')
          .eq('outlet_id', outletId)
          .eq('date', shiftDate)
          .order('opened_at', { ascending: true })
      : supabase
          .from('shifts')
          .select('id, date, open_cash, close_cash, expected_cash, discrepancy, opened_at, closed_at, status, employees(nama)')
          .eq('outlet_id', outletId)
          .gte('date', start.slice(0, 10))
          .lte('date', end.slice(0, 10))
          .order('date', { ascending: true })

    const [cfRes, shiftRes] = await Promise.all([cfPromise, shiftPromise])
    setCashFlows((cfRes.data as CashFlowSummaryRow[]) ?? [])
    setShifts((shiftRes.data as unknown as ShiftSummaryRow[]) ?? [])
  }

  async function fetchDaily() {
    if (!outletId) return
    setLoading(true)
    setFetchError(null)
    const start = `${date}T00:00:00`
    const end = `${date}T23:59:59`
    void fetchAccountingExtras(start, end, date)
    let q = supabase
      .from('transactions')
      .select(txnSelect())
      .eq('outlet_id', outletId)
      .eq('status', 'completed')
      .gte('created_at', start)
      .lte('created_at', end)
      .order('created_at', { ascending: true })
      .limit(500)
    if (filterPaymentMethod) q = q.eq('payment_method', filterPaymentMethod)
    let { data, error } = await q
    if (error && /amount_paid|schema cache|column.*not found/i.test(error.message)) {
      let q2 = supabase
        .from('transactions')
        .select(txnSelectMinimal())
        .eq('outlet_id', outletId)
        .eq('status', 'completed')
        .gte('created_at', start)
        .lte('created_at', end)
        .order('created_at', { ascending: true })
        .limit(500)
      if (filterPaymentMethod) q2 = q2.eq('payment_method', filterPaymentMethod)
      const res2 = await q2
      data = res2.data
      error = res2.error
    }
    if (error) setFetchError(error.message)
    else setFetchError(null)
    setTxns(((data as unknown) as TxnRow[]) ?? [])
    setExpanded({})
    setLoading(false)
  }

  async function fetchMonthly() {
    if (!outletId) return
    setLoading(true)
    setFetchError(null)
    const start = `${month}-01T00:00:00`
    const endOfMonth = new Date(parseInt(month.slice(0, 4), 10), parseInt(month.slice(5, 7), 10), 0)
    const end = `${month}-${String(endOfMonth.getDate()).padStart(2, '0')}T23:59:59`
    void fetchAccountingExtras(start, end)
    let q = supabase
      .from('transactions')
      .select(txnSelect())
      .eq('outlet_id', outletId)
      .eq('status', 'completed')
      .gte('created_at', start)
      .lte('created_at', end)
      .order('created_at', { ascending: true })
      .limit(2000)
    if (filterPaymentMethod) q = q.eq('payment_method', filterPaymentMethod)
    let { data, error } = await q
    if (error && /amount_paid|schema cache|column.*not found/i.test(error.message)) {
      let q2 = supabase
        .from('transactions')
        .select(txnSelectMinimal())
        .eq('outlet_id', outletId)
        .eq('status', 'completed')
        .gte('created_at', start)
        .lte('created_at', end)
        .order('created_at', { ascending: true })
        .limit(2000)
      if (filterPaymentMethod) q2 = q2.eq('payment_method', filterPaymentMethod)
      const res2 = await q2
      data = res2.data
      error = res2.error
    }
    if (error) setFetchError(error.message)
    else setFetchError(null)
    setTxns(((data as unknown) as TxnRow[]) ?? [])
    setExpanded({})
    setLoading(false)
  }

  async function fetchYearly() {
    if (!outletId) return
    setLoading(true)
    setFetchError(null)
    const start = `${year}-01-01T00:00:00`
    const end = `${year}-12-31T23:59:59`
    void fetchAccountingExtras(start, end)
    let q = supabase
      .from('transactions')
      .select(txnSelect())
      .eq('outlet_id', outletId)
      .eq('status', 'completed')
      .gte('created_at', start)
      .lte('created_at', end)
      .order('created_at', { ascending: true })
      .limit(10000)
    if (filterPaymentMethod) q = q.eq('payment_method', filterPaymentMethod)
    let { data, error } = await q
    if (error && /amount_paid|schema cache|column.*not found/i.test(error.message)) {
      let q2 = supabase
        .from('transactions')
        .select(txnSelectMinimal())
        .eq('outlet_id', outletId)
        .eq('status', 'completed')
        .gte('created_at', start)
        .lte('created_at', end)
        .order('created_at', { ascending: true })
        .limit(10000)
      if (filterPaymentMethod) q2 = q2.eq('payment_method', filterPaymentMethod)
      const res2 = await q2
      data = res2.data
      error = res2.error
    }
    if (error) setFetchError(error.message)
    else setFetchError(null)
    setTxns(((data as unknown) as TxnRow[]) ?? [])
    setExpanded({})
    setLoading(false)
  }

  const filteredTxns = useMemo(() => {
    let list = txns
    if (filterCategoryId) {
      list = list.filter((t) =>
        t.transaction_items?.some((it) => it.products?.category_id === filterCategoryId)
      )
    }
    if (filterProductId) {
      list = list.filter((t) => t.transaction_items?.some((it) => it.product_id === filterProductId))
    }
    if (filterBarberId) {
      list = list.filter((t) => t.barber_id === filterBarberId)
    }
    return list
  }, [txns, filterCategoryId, filterProductId, filterBarberId])

  /** Total bersih = Subtotal - Diskon + Pajak (yang dibayar, jangan ikut nominal subtotal) */
  const getBersihTotal = (t: TxnRow) =>
    Number(t.subtotal ?? 0) - Number(t.discount ?? 0) + Number(t.tax ?? 0)

  /** Total HPP (cost) dari item-item transaksi: sum (cost * qty) */
  const getTotalCost = (t: TxnRow) =>
    (t.transaction_items ?? []).reduce(
      (sum, it) => sum + (Number(it.products?.cost ?? 0) * Number(it.qty)),
      0
    )

  const totals = useMemo(() => {
    const subtotal = filteredTxns.reduce((s, t) => s + Number(t.subtotal ?? 0), 0)
    const discount = filteredTxns.reduce((s, t) => s + Number(t.discount ?? 0), 0)
    const tax = filteredTxns.reduce((s, t) => s + Number(t.tax ?? 0), 0)
    const total = filteredTxns.reduce((s, t) => s + getBersihTotal(t), 0)
    const totalCost = filteredTxns.reduce((s, t) => s + getTotalCost(t), 0)
    const profit = total - totalCost
    const byMethod = filteredTxns.reduce(
      (acc, t) => {
        const m = t.payment_method ?? 'other'
        if (m === 'qris_cash') {
          acc['cash'] = (acc['cash'] ?? 0) + Number(t.cash_amount ?? 0)
          acc['qris'] = (acc['qris'] ?? 0) + Number(t.qris_amount ?? 0)
        } else {
          acc[m] = (acc[m] ?? 0) + getBersihTotal(t)
        }
        return acc
      },
      {} as Record<string, number>
    )
    const totalTip = filteredTxns.reduce((s, t) => s + Number(t.tip_amount ?? 0), 0)
    return { subtotal, discount, tax, total, totalCost, profit, totalTip, count: filteredTxns.length, byMethod }
  }, [filteredTxns])

  /** Data akuntansi: Laba Rugi, Arus Kas per kategori, & Rekap Shift */
  const accounting = useMemo(() => {
    const grossSales = totals.subtotal
    const discount = totals.discount
    const netSales = totals.subtotal - totals.discount
    const taxCollected = totals.tax
    const cogs = totals.totalCost
    const grossProfit = netSales - cogs
    const grossMarginPct = netSales > 0 ? (grossProfit / netSales) * 100 : 0

    const expenseCategories = ['gaji', 'operasional', 'pembelian', 'lainnya']
    const cfInByCat: Record<string, number> = {}
    const cfOutByCat: Record<string, number> = {}
    let totalCashIn = 0
    let totalCashOut = 0

    for (const cf of cashFlows) {
      const amt = Number(cf.amount ?? 0)
      if (cf.type === 'in') {
        totalCashIn += amt
        cfInByCat[cf.category] = (cfInByCat[cf.category] ?? 0) + amt
      } else {
        totalCashOut += amt
        cfOutByCat[cf.category] = (cfOutByCat[cf.category] ?? 0) + amt
      }
    }

    const totalOperatingExpense = expenseCategories.reduce((s, c) => s + (cfOutByCat[c] ?? 0), 0)
    const netOperatingProfit = grossProfit - totalOperatingExpense
    const netMarginPct = netSales > 0 ? (netOperatingProfit / netSales) * 100 : 0

    const totalOpenCash = shifts.reduce((s, sh) => s + Number(sh.open_cash ?? 0), 0)
    const totalCloseCash = shifts.reduce((s, sh) => s + (sh.close_cash != null ? Number(sh.close_cash) : 0), 0)
    const totalExpectedCash = shifts.reduce((s, sh) => s + (sh.expected_cash != null ? Number(sh.expected_cash) : 0), 0)
    const totalDiscrepancy = shifts.reduce((s, sh) => s + (sh.discrepancy != null ? Number(sh.discrepancy) : 0), 0)
    const hasClosedShift = shifts.some((sh) => sh.status === 'closed')
    const allClosed = shifts.length > 0 && shifts.every((sh) => sh.status === 'closed')
    const earliestOpen = shifts.length > 0 ? shifts[0].opened_at : null
    const closedTimes = shifts.map((sh) => sh.closed_at).filter((v): v is string => !!v).sort()
    const latestClose = closedTimes.length > 0 ? closedTimes[closedTimes.length - 1] : null
    const estimatedCurrentCash = totalOpenCash + (totals.byMethod['cash'] ?? 0) - totalCashOut

    return {
      grossSales,
      discount,
      netSales,
      taxCollected,
      cogs,
      grossProfit,
      grossMarginPct,
      cfInByCat,
      cfOutByCat,
      totalCashIn,
      totalCashOut,
      netCashFlow: totalCashIn - totalCashOut,
      totalOperatingExpense,
      netOperatingProfit,
      netMarginPct,
      totalOpenCash,
      totalCloseCash,
      totalExpectedCash,
      totalDiscrepancy,
      hasClosedShift,
      allClosed,
      earliestOpen,
      latestClose,
      estimatedCurrentCash,
    }
  }, [totals, cashFlows, shifts])

  /** Rekap penjualan & margin per produk/jasa */
  const productSummary = useMemo(() => {
    const map: Record<string, { id: string; name: string; sku: string; qty: number; revenue: number; cost: number }> = {}
    for (const t of filteredTxns) {
      for (const it of t.transaction_items ?? []) {
        const pid = it.product_id
        if (!pid) continue
        if (!map[pid]) {
          map[pid] = {
            id: pid,
            name: it.products?.name ?? '-',
            sku: it.products?.sku ?? '-',
            qty: 0,
            revenue: 0,
            cost: 0,
          }
        }
        const q = Number(it.qty ?? 0)
        map[pid].qty += q
        map[pid].revenue += Number(it.total ?? 0)
        map[pid].cost += Number(it.products?.cost ?? 0) * q
      }
    }
    return Object.values(map)
      .map((r) => ({
        ...r,
        profit: r.revenue - r.cost,
        marginPct: r.revenue > 0 ? ((r.revenue - r.cost) / r.revenue) * 100 : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue)
  }, [filteredTxns])

  function exportCSV() {
    const escapeCsv = (val: string | number) => `"${String(val).replace(/"/g, '""')}"`
    const rows: string[] = []
    const periodLabel = effectivePeriod === 'day' ? date : effectivePeriod === 'month' ? month : year
    rows.push(['LAPORAN AKUNTANSI & PENJUALAN', outlet?.name ?? ''].map(escapeCsv).join(','))
    rows.push(['Periode', periodLabel].map(escapeCsv).join(','))
    rows.push('')
    rows.push(['RINGKASAN LABA RUGI (INCOME STATEMENT)', 'Nominal (Rp)'].map(escapeCsv).join(','))
    rows.push(['Penjualan Kotor (Gross Sales)', accounting.grossSales].map(escapeCsv).join(','))
    rows.push(['Diskon Penjualan', -accounting.discount].map(escapeCsv).join(','))
    rows.push(['Penjualan Bersih (Net Sales)', accounting.netSales].map(escapeCsv).join(','))
    rows.push(['Harga Pokok Penjualan (HPP)', -accounting.cogs].map(escapeCsv).join(','))
    rows.push(['Laba Kotor (Gross Profit)', accounting.grossProfit].map(escapeCsv).join(','))
    rows.push(['Beban Operasional (Gaji/Operasional/Pembelian/Lainnya)', -accounting.totalOperatingExpense].map(escapeCsv).join(','))
    rows.push(['Laba Bersih Operasional (Net Profit)', accounting.netOperatingProfit].map(escapeCsv).join(','))
    rows.push('')
    rows.push(['DAFTAR TRANSAKSI'].map(escapeCsv).join(','))
    rows.push(['No. Transaksi', 'Waktu', 'Kasir', 'Barber', 'Produk', 'Metode', 'Subtotal', 'Diskon', 'Pajak', 'Total', 'HPP', 'Laba'].map(escapeCsv).join(','))
    for (const t of filteredTxns) {
      const prodStr = (t.transaction_items ?? []).map((i) => `${i.products?.name ?? '-'} x${i.qty}`).join('; ')
      const barberName = t.barber_id ? (barbers.find((b) => b.id === t.barber_id)?.nama ?? '-') : '-'
      const bersih = getBersihTotal(t)
      const hpp = getTotalCost(t)
      rows.push([
        t.transaction_number,
        new Date(t.created_at).toLocaleString('id-ID'),
        t.employees?.nama ?? '-',
        barberName,
        prodStr || '-',
        t.payment_method === 'qris_cash' ? 'QRIS + Tunai' : t.payment_method,
        Number(t.subtotal ?? 0),
        Number(t.discount ?? 0),
        Number(t.tax ?? 0),
        bersih,
        hpp,
        bersih - hpp,
      ].map(escapeCsv).join(','))
    }
    const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `laporan-${periodLabel}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  /** Total penjualan per produk oleh barber terpilih (hanya bermakna saat filter by barber aktif) */
  const barberProductTotals = useMemo(() => {
    if (!filterBarberId || filteredTxns.length === 0) return []
    const byProduct: Record<
      string,
      { productId: string; productName: string; sku: string; qty: number; total: number }
    > = {}
    for (const t of filteredTxns) {
      for (const it of t.transaction_items ?? []) {
        const pid = it.product_id
        if (!pid) continue
        if (!byProduct[pid]) {
          byProduct[pid] = {
            productId: pid,
            productName: it.products?.name ?? '-',
            sku: it.products?.sku ?? '-',
            qty: 0,
            total: 0,
          }
        }
        byProduct[pid].qty += Number(it.qty ?? 0)
        byProduct[pid].total += Number(it.total ?? 0)
      }
    }
    return Object.values(byProduct).sort((a, b) => b.total - a.total)
  }, [filterBarberId, filteredTxns])

  const effectivePeriod = isKasir ? 'day' : period

  const grouped = useMemo(() => {
    if (effectivePeriod === 'day') return []
    if (effectivePeriod === 'month') {
      const byDay: Record<string, { total: number; totalCost: number; count: number }> = {}
      for (const t of filteredTxns) {
        const d = t.created_at.slice(0, 10)
        if (!byDay[d]) byDay[d] = { total: 0, totalCost: 0, count: 0 }
        byDay[d].total += getBersihTotal(t)
        byDay[d].totalCost += getTotalCost(t)
        byDay[d].count += 1
      }
      return Object.entries(byDay)
        .map(([key, v]) => ({ key, ...v, profit: v.total - v.totalCost }))
        .sort((a, b) => a.key.localeCompare(b.key))
    }
    const byMonth: Record<string, { total: number; totalCost: number; count: number }> = {}
    for (const t of filteredTxns) {
      const m = t.created_at.slice(0, 7)
      if (!byMonth[m]) byMonth[m] = { total: 0, totalCost: 0, count: 0 }
      byMonth[m].total += getBersihTotal(t)
      byMonth[m].totalCost += getTotalCost(t)
      byMonth[m].count += 1
    }
    return Object.entries(byMonth)
      .map(([key, v]) => ({ key, ...v, profit: v.total - v.totalCost }))
      .sort((a, b) => a.key.localeCompare(b.key))
  }, [effectivePeriod, filteredTxns])

  function toggle(id: string) {
    setExpanded((p) => ({ ...p, [id]: !p[id] }))
  }

  async function handleDeleteTxnConfirm() {
    if (!deleteTarget) return
    const { data, error } = await supabase.rpc('delete_transaction_cascade', { p_transaction_id: deleteTarget.id })
    const res = data as { ok?: boolean; error?: string } | null
    setDeleteTarget(null)
    if (error || !res?.ok) {
      alert(res?.error || error?.message || 'Gagal menghapus transaksi')
      return
    }
    // Refetch data
    if (effectivePeriod === 'day') fetchDaily()
    else if (effectivePeriod === 'month') fetchMonthly()
    else fetchYearly()
  }

  if (!outletId && !isSuperAdmin) return (
    <div className="card">
      <p className="font-medium text-gray-900 dark:text-white">Outlet belum diatur</p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
        Minta admin/manager mengaitkan karyawan Anda ke outlet di menu Karyawan → Edit.
      </p>
    </div>
  )

  return (
    <div>
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Laporan</h1>
      <div className="card mt-4 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Periode:</span>
          <button type="button" className={effectivePeriod === 'day' ? 'btn-primary' : 'btn-secondary'} onClick={() => setPeriod('day')}>Harian</button>
          {!isKasir && (
            <>
              <button type="button" className={period === 'month' ? 'btn-primary' : 'btn-secondary'} onClick={() => setPeriod('month')}>Bulanan</button>
              <button type="button" className={period === 'year' ? 'btn-primary' : 'btn-secondary'} onClick={() => setPeriod('year')}>Tahunan</button>
            </>
          )}
          {effectivePeriod === 'day' && <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="input w-40" />}
          {!isKasir && period === 'month' && <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="input w-40" />}
          {!isKasir && period === 'year' && <input type="number" min={2020} max={2030} value={year} onChange={(e) => setYear(e.target.value)} className="input w-24" />}
        </div>
        <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-gray-200 dark:border-gray-700">
          <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Filter:</span>
          <label className="flex items-center gap-2">
            <span className="text-sm text-gray-600 dark:text-gray-400">Kategori</span>
            <select
              value={filterCategoryId}
              onChange={(e) => {
                setFilterCategoryId(e.target.value)
                if (filterProductId && e.target.value) {
                  const prod = products.find((p) => p.id === filterProductId)
                  if (prod && prod.category_id !== e.target.value) setFilterProductId('')
                }
              }}
              className="input w-48 min-w-0"
            >
              <option value="">Semua kategori</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-sm text-gray-600 dark:text-gray-400">Produk</span>
            <select
              value={filterProductId}
              onChange={(e) => setFilterProductId(e.target.value)}
              className="input w-56 min-w-0"
            >
              <option value="">Semua produk</option>
              {(filterCategoryId ? products.filter((p) => p.category_id === filterCategoryId) : products).map((p) => (
                <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>
              ))}
            </select>
          </label>
          {isBarbershop && (
            <label className="flex items-center gap-2">
              <span className="text-sm text-gray-600 dark:text-gray-400">Barber</span>
              <select
                value={filterBarberId}
                onChange={(e) => setFilterBarberId(e.target.value)}
                className="input w-48 min-w-0"
              >
                <option value="">Semua barber</option>
                {barbers.map((b) => (
                  <option key={b.id} value={b.id}>{b.nama}</option>
                ))}
              </select>
            </label>
          )}
          <label className="flex items-center gap-2">
            <span className="text-sm text-gray-600 dark:text-gray-400">Metode bayar</span>
            <select
              value={filterPaymentMethod}
              onChange={(e) => setFilterPaymentMethod(e.target.value as '' | 'cash' | 'transfer' | 'qris' | 'qris_cash' | 'other')}
              className="input w-40 min-w-0"
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m.value || 'all'} value={m.value}>{m.label}</option>
              ))}
            </select>
          </label>
          {(filterCategoryId || filterProductId || filterBarberId || filterPaymentMethod) && (
            <button
              type="button"
              className="btn-secondary text-sm"
              onClick={() => {
                setFilterCategoryId('')
                setFilterProductId('')
                setFilterBarberId('')
                setFilterPaymentMethod('')
              }}
            >
              Reset filter
            </button>
          )}
        </div>
      </div>
      {fetchError && (
        <div className="mt-4 p-4 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200">
          <p className="font-medium">Gagal memuat data laporan</p>
          <p className="text-sm mt-1">{fetchError}</p>
          <p className="text-sm mt-2">Pastikan migration kolom amount_paid/tip sudah dijalankan di Supabase (Dashboard → SQL Editor).</p>
        </div>
      )}
      {loading ? (
        <div className="mt-4">Memuat...</div>
      ) : (
        <div className="card mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-semibold text-lg">
              {effectivePeriod === 'day' ? `Laporan Harian - ${date}` : effectivePeriod === 'month' ? `Laporan Bulanan - ${month}` : `Laporan Tahunan - ${year}`}
            </h3>
            <div className="flex items-center gap-2 print:hidden">
              <button type="button" className="btn-secondary text-sm py-1.5 px-3" onClick={exportCSV}>
                Export CSV (Excel)
              </button>
              <button type="button" className="btn-secondary text-sm py-1.5 px-3" onClick={() => window.print()}>
                Cetak / PDF
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4 mt-4">
            <div className="card">
              <p className="text-sm text-gray-600 dark:text-gray-400">Total penjualan (bersih)</p>
              <p className="text-xl font-bold text-primary-600">Rp {totals.total.toLocaleString('id-ID')}</p>
              <p className="text-xs text-gray-500 mt-0.5">Subtotal − Diskon + Pajak</p>
            </div>
            <div className="card">
              <p className="text-sm text-gray-600 dark:text-gray-400">Total HPP</p>
              <p className="text-xl font-bold text-amber-700 dark:text-amber-400">Rp {totals.totalCost.toLocaleString('id-ID')}</p>
              <p className="text-xs text-gray-500 mt-0.5">Harga pokok penjualan</p>
            </div>
            <div className="card border-l-4 border-l-emerald-600">
              <p className="text-sm text-gray-600 dark:text-gray-400">Keuntungan</p>
              <p className={`text-xl font-bold ${totals.profit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                Rp {totals.profit.toLocaleString('id-ID')}
              </p>
              <p className="text-xs text-gray-500 mt-0.5">Penjualan − HPP</p>
            </div>
            <div className="card">
              <p className="text-sm text-gray-600 dark:text-gray-400">Jumlah transaksi</p>
              <p className="text-xl font-bold">{totals.count}</p>
            </div>
            <div className="card">
              <p className="text-sm text-gray-600 dark:text-gray-400">Total diskon</p>
              <p className="text-xl font-bold text-green-600">Rp {totals.discount.toLocaleString('id-ID')}</p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-2">
            <div className="card">
              <p className="text-sm text-gray-600 dark:text-gray-400">Total pajak</p>
              <p className="text-xl font-bold">Rp {totals.tax.toLocaleString('id-ID')}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-4">
            <div className="card border-l-4 border-l-emerald-500">
              <p className="text-sm text-gray-600 dark:text-gray-400">Total Tunai</p>
              <p className="text-xl font-bold text-emerald-700 dark:text-emerald-400">Rp {(totals.byMethod['cash'] ?? 0).toLocaleString('id-ID')}</p>
            </div>
            <div className="card border-l-4 border-l-blue-500">
              <p className="text-sm text-gray-600 dark:text-gray-400">Total Transfer</p>
              <p className="text-xl font-bold text-blue-700 dark:text-blue-400">Rp {(totals.byMethod['transfer'] ?? 0).toLocaleString('id-ID')}</p>
            </div>
            <div className="card border-l-4 border-l-violet-500">
              <p className="text-sm text-gray-600 dark:text-gray-400">Total QRIS</p>
              <p className="text-xl font-bold text-violet-700 dark:text-violet-400">Rp {(totals.byMethod['qris'] ?? 0).toLocaleString('id-ID')}</p>
            </div>
          </div>

          {effectivePeriod === 'day' && (
            <div className="card mt-4 border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h4 className="font-semibold text-base text-gray-900 dark:text-white">
                  Ringkasan Kas & Jam Shift Hari Ini ({date})
                </h4>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {shifts.length === 0 ? 'Belum ada shift tercatat' : `${shifts.length} shift tercatat`}
                </span>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
                <div className="p-3 rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Waktu Buka Shift</p>
                  <p className="font-semibold text-gray-900 dark:text-white mt-0.5">
                    {accounting.earliestOpen
                      ? new Date(accounting.earliestOpen).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                      : '-'}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Waktu Tutup Shift</p>
                  <p className="font-semibold text-gray-900 dark:text-white mt-0.5">
                    {shifts.length === 0
                      ? '-'
                      : accounting.allClosed && accounting.latestClose
                      ? new Date(accounting.latestClose).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                      : 'Masih Aktif'}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Modal Awal Kas</p>
                  <p className="font-semibold tabular-nums mt-0.5">
                    Rp {accounting.totalOpenCash.toLocaleString('id-ID')}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {accounting.hasClosedShift ? 'Kas Akhir (Aktual Laci)' : 'Estimasi Kas Laci'}
                  </p>
                  <p className="font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">
                    Rp {(accounting.hasClosedShift ? accounting.totalCloseCash : accounting.estimatedCurrentCash).toLocaleString('id-ID')}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Selisih Kas (Tutup Shift)</p>
                  <p className={`font-semibold tabular-nums mt-0.5 ${
                    !accounting.hasClosedShift
                      ? 'text-gray-500'
                      : accounting.totalDiscrepancy === 0
                      ? 'text-emerald-600'
                      : 'text-red-600'
                  }`}>
                    {accounting.hasClosedShift ? `Rp ${accounting.totalDiscrepancy.toLocaleString('id-ID')}` : '-'}
                  </p>
                </div>
              </div>
              {shifts.length > 0 && (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-gray-200 dark:border-gray-700 text-gray-500">
                        <th className="text-left py-1.5 px-2">Kasir</th>
                        <th className="text-left py-1.5 px-2">Buka</th>
                        <th className="text-left py-1.5 px-2">Tutup</th>
                        <th className="text-right py-1.5 px-2">Modal Awal</th>
                        <th className="text-right py-1.5 px-2">Kas Diharapkan</th>
                        <th className="text-right py-1.5 px-2">Kas Laci</th>
                        <th className="text-right py-1.5 px-2">Selisih</th>
                        <th className="text-center py-1.5 px-2">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shifts.map((sh) => (
                        <tr key={sh.id} className="border-b border-gray-100 dark:border-gray-800 last:border-0">
                          <td className="py-1.5 px-2 font-medium">{sh.employees?.nama ?? '-'}</td>
                          <td className="py-1.5 px-2">{new Date(sh.opened_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</td>
                          <td className="py-1.5 px-2">{sh.closed_at ? new Date(sh.closed_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '-'}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums">Rp {Number(sh.open_cash).toLocaleString('id-ID')}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums">{sh.expected_cash != null ? `Rp ${Number(sh.expected_cash).toLocaleString('id-ID')}` : '-'}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums">{sh.close_cash != null ? `Rp ${Number(sh.close_cash).toLocaleString('id-ID')}` : '-'}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums">{sh.discrepancy != null ? `Rp ${Number(sh.discrepancy).toLocaleString('id-ID')}` : '-'}</td>
                          <td className="py-1.5 px-2 text-center">
                            <span className={sh.status === 'open' ? 'text-amber-600 font-medium' : 'text-emerald-600'}>
                              {sh.status === 'open' ? 'Aktif' : 'Tutup'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
            <div className="card">
              <h4 className="font-semibold text-base text-gray-900 dark:text-white mb-3">
                Laporan Laba Rugi (Income Statement)
              </h4>
              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-gray-600 dark:text-gray-400">Penjualan Kotor (Gross Sales)</span>
                  <span className="tabular-nums font-medium">Rp {accounting.grossSales.toLocaleString('id-ID')}</span>
                </div>
                <div className="flex justify-between text-rose-600 dark:text-rose-400">
                  <span>(−) Diskon Penjualan</span>
                  <span className="tabular-nums">− Rp {accounting.discount.toLocaleString('id-ID')}</span>
                </div>
                <div className="flex justify-between font-semibold border-t border-gray-200 dark:border-gray-700 pt-1.5">
                  <span>Penjualan Bersih (Net Sales)</span>
                  <span className="tabular-nums">Rp {accounting.netSales.toLocaleString('id-ID')}</span>
                </div>
                <div className="flex justify-between text-amber-700 dark:text-amber-400">
                  <span>(−) Harga Pokok Penjualan (HPP / COGS)</span>
                  <span className="tabular-nums">− Rp {accounting.cogs.toLocaleString('id-ID')}</span>
                </div>
                <div className="flex justify-between font-semibold border-t border-gray-200 dark:border-gray-700 pt-1.5">
                  <span>Laba Kotor (Gross Profit) · {accounting.grossMarginPct.toFixed(1)}%</span>
                  <span className="tabular-nums text-emerald-700 dark:text-emerald-400">
                    Rp {accounting.grossProfit.toLocaleString('id-ID')}
                  </span>
                </div>
                <div className="pt-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  Beban Operasional & Pengeluaran
                </div>
                {(['gaji', 'operasional', 'pembelian', 'lainnya'] as const).map((cat) => (
                  <div key={cat} className="flex justify-between text-gray-700 dark:text-gray-300 pl-2">
                    <span>{CASH_FLOW_CATEGORY_LABELS[cat]}</span>
                    <span className="tabular-nums">− Rp {(accounting.cfOutByCat[cat] ?? 0).toLocaleString('id-ID')}</span>
                  </div>
                ))}
                <div className="flex justify-between font-bold text-base border-t-2 border-gray-300 dark:border-gray-600 pt-2 mt-2">
                  <span>Laba Bersih Operasional · {accounting.netMarginPct.toFixed(1)}%</span>
                  <span className={`tabular-nums ${accounting.netOperatingProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                    Rp {accounting.netOperatingProfit.toLocaleString('id-ID')}
                  </span>
                </div>
                {accounting.taxCollected > 0 && (
                  <div className="flex justify-between text-xs text-gray-500 pt-1">
                    <span>Pajak Dipungut (Terpisah dari Laba)</span>
                    <span className="tabular-nums">Rp {accounting.taxCollected.toLocaleString('id-ID')}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="card">
              <h4 className="font-semibold text-base text-gray-900 dark:text-white mb-3">
                Rekonsiliasi Arus Kas (Cash Flow)
              </h4>
              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between text-emerald-700 dark:text-emerald-400 font-medium">
                  <span>Total Kas Masuk (Inflow)</span>
                  <span className="tabular-nums">+ Rp {accounting.totalCashIn.toLocaleString('id-ID')}</span>
                </div>
                {Object.entries(accounting.cfInByCat).map(([cat, amt]) => (
                  <div key={`in-${cat}`} className="flex justify-between text-xs text-gray-600 dark:text-gray-400 pl-3">
                    <span>{CASH_FLOW_CATEGORY_LABELS[cat] ?? cat}</span>
                    <span className="tabular-nums">Rp {amt.toLocaleString('id-ID')}</span>
                  </div>
                ))}
                <div className="flex justify-between text-rose-600 dark:text-rose-400 font-medium pt-2">
                  <span>Total Kas Keluar (Outflow)</span>
                  <span className="tabular-nums">− Rp {accounting.totalCashOut.toLocaleString('id-ID')}</span>
                </div>
                {Object.entries(accounting.cfOutByCat).map(([cat, amt]) => (
                  <div key={`out-${cat}`} className="flex justify-between text-xs text-gray-600 dark:text-gray-400 pl-3">
                    <span>{CASH_FLOW_CATEGORY_LABELS[cat] ?? cat}</span>
                    <span className="tabular-nums">Rp {amt.toLocaleString('id-ID')}</span>
                  </div>
                ))}
                <div className="flex justify-between font-bold text-base border-t-2 border-gray-300 dark:border-gray-600 pt-2 mt-2">
                  <span>Arus Kas Bersih (Net Cash Flow)</span>
                  <span className={`tabular-nums ${accounting.netCashFlow >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                    Rp {accounting.netCashFlow.toLocaleString('id-ID')}
                  </span>
                </div>
                {totals.totalTip > 0 && (
                  <div className="flex justify-between text-xs text-amber-700 dark:text-amber-300 pt-1">
                    <span>Total Tip Diterima Karyawan/Barber</span>
                    <span className="tabular-nums">Rp {totals.totalTip.toLocaleString('id-ID')}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {productSummary.length > 0 && (
            <div className="card mt-4">
              <h4 className="font-semibold text-base text-gray-900 dark:text-white mb-3">
                Rekap Penjualan & Margin per Produk / Jasa
              </h4>
              <div className="overflow-x-auto max-h-80">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 dark:border-gray-600">
                      <th className="text-left py-2 px-2">Produk / Jasa</th>
                      <th className="text-left py-2 px-2">SKU</th>
                      <th className="text-right py-2 px-2">Qty</th>
                      <th className="text-right py-2 px-2">Penjualan</th>
                      <th className="text-right py-2 px-2">HPP</th>
                      <th className="text-right py-2 px-2">Laba Kotor</th>
                      <th className="text-right py-2 px-2">Margin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productSummary.map((p) => (
                      <tr key={p.id} className="border-b border-gray-100 dark:border-gray-800">
                        <td className="py-2 px-2 font-medium">{p.name}</td>
                        <td className="py-2 px-2 text-gray-500">{p.sku}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{p.qty}</td>
                        <td className="py-2 px-2 text-right tabular-nums">Rp {p.revenue.toLocaleString('id-ID')}</td>
                        <td className="py-2 px-2 text-right tabular-nums text-amber-700 dark:text-amber-400">
                          Rp {p.cost.toLocaleString('id-ID')}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums font-medium text-emerald-700 dark:text-emerald-400">
                          Rp {p.profit.toLocaleString('id-ID')}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums">{p.marginPct.toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {effectivePeriod !== 'day' && (
            <div className="card mt-4 overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2">{effectivePeriod === 'month' ? 'Tanggal' : 'Bulan'}</th>
                    <th className="text-right py-2">Transaksi</th>
                    <th className="text-right py-2">Total penjualan</th>
                    <th className="text-right py-2">Keuntungan</th>
                  </tr>
                </thead>
                <tbody>
                  {grouped.map((g) => (
                    <tr key={g.key} className="border-b">
                      <td className="py-2">{g.key}</td>
                      <td className="py-2 text-right">{g.count}</td>
                      <td className="py-2 text-right">Rp {Number(g.total).toLocaleString('id-ID')}</td>
                      <td className={`py-2 text-right font-medium ${g.profit >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                        Rp {Number(g.profit).toLocaleString('id-ID')}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t">
                    <td className="py-2 font-semibold">TOTAL</td>
                    <td className="py-2 text-right font-semibold">{totals.count}</td>
                    <td className="py-2 text-right font-semibold">Rp {totals.total.toLocaleString('id-ID')}</td>
                    <td className={`py-2 text-right font-semibold ${totals.profit >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                      Rp {totals.profit.toLocaleString('id-ID')}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {isBarbershop && filteredTxns.length > 0 && (
            <div className="card mt-4">
              <div className="mb-3">
                <h3 className="font-semibold text-lg">Rekap per Barber (bagi hasil)</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Hanya menghitung item <strong>jasa barber</strong> (produk barang tidak masuk hitungan bagi hasil).
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-gray-200 dark:border-gray-600">
                      <th className="text-left py-2">Barber</th>
                      <th className="text-right py-2">% Bagi hasil</th>
                      <th className="text-right py-2">Transaksi</th>
                      <th className="text-right py-2">Penjualan Jasa</th>
                      <th className="text-right py-2">Total HPP</th>
                      <th className="text-right py-2">Keuntungan</th>
                      <th className="text-right py-2">Bagi hasil (Rp)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const byBarber: Record<string, { total: number; totalCost: number; count: number }> = {}
                      for (const t of filteredTxns) {
                        const bid = t.barber_id ?? '_tanpa_barber'
                        if (!byBarber[bid]) byBarber[bid] = { total: 0, totalCost: 0, count: 0 }
                        const serviceItems = (t.transaction_items ?? []).filter((it) => it.products?.is_service === true)
                        if (serviceItems.length === 0) continue
                        const serviceRaw = serviceItems.reduce((s, it) => s + Number(it.total ?? 0), 0)
                        const sub = Number(t.subtotal ?? 0)
                        const discRatio = sub > 0 ? Math.min(1, serviceRaw / sub) : 0
                        const serviceNet = Math.max(0, serviceRaw - Number(t.discount ?? 0) * discRatio)
                        const serviceCost = serviceItems.reduce(
                          (s, it) => s + Number(it.products?.cost ?? 0) * Number(it.qty ?? 0),
                          0
                        )
                        byBarber[bid].total += serviceNet
                        byBarber[bid].totalCost += serviceCost
                        byBarber[bid].count += 1
                      }
                      return Object.entries(byBarber)
                        .map(([bid, v]) => {
                          const barber = bid === '_tanpa_barber' ? null : barbers.find((b) => b.id === bid)
                          const profit = v.total - v.totalCost
                          const pct = barber?.profit_share_percent ?? 0
                          const shareAmount = pct ? (profit * pct) / 100 : 0
                          return {
                            barberId: bid,
                            barberName: bid === '_tanpa_barber' ? '(Tanpa barber)' : barber?.nama ?? '-',
                            profitSharePercent: pct,
                            shareAmount,
                            ...v,
                            profit,
                          }
                        })
                        .sort((a, b) => b.total - a.total)
                        .map((row) => (
                          <tr key={row.barberId} className="border-b border-gray-100 dark:border-gray-700">
                            <td className="py-2 font-medium">{row.barberName}</td>
                            <td className="py-2 text-right tabular-nums">{row.profitSharePercent ? `${row.profitSharePercent}%` : '-'}</td>
                            <td className="py-2 text-right tabular-nums">{row.count}</td>
                            <td className="py-2 text-right tabular-nums">Rp {row.total.toLocaleString('id-ID')}</td>
                            <td className="py-2 text-right tabular-nums">Rp {row.totalCost.toLocaleString('id-ID')}</td>
                            <td className={`py-2 text-right font-medium tabular-nums ${row.profit >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                              Rp {row.profit.toLocaleString('id-ID')}
                            </td>
                            <td className="py-2 text-right font-medium tabular-nums text-primary-600">
                              {row.shareAmount ? `Rp ${Math.round(row.shareAmount).toLocaleString('id-ID')}` : '-'}
                            </td>
                          </tr>
                        ))
                    })()}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {isBarbershop && filterBarberId && barberProductTotals.length > 0 && (
            <div className="card mt-4">
              <h3 className="font-semibold text-lg mb-3">
                Total penjualan per produk — {barbers.find((b) => b.id === filterBarberId)?.nama ?? 'Barber'}
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-gray-200 dark:border-gray-600">
                      <th className="text-left py-2">Produk</th>
                      <th className="text-right py-2">Qty terjual</th>
                      <th className="text-right py-2">Total penjualan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {barberProductTotals.map((row) => (
                      <tr key={row.productId} className="border-b border-gray-100 dark:border-gray-700">
                        <td className="py-2">
                          <span className="font-medium">{row.productName}</span>
                          <span className="text-gray-500 dark:text-gray-400 ml-1">({row.sku})</span>
                        </td>
                        <td className="py-2 text-right tabular-nums">{row.qty.toLocaleString('id-ID')}</td>
                        <td className="py-2 text-right font-medium tabular-nums">
                          Rp {row.total.toLocaleString('id-ID')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t font-semibold">
                      <td className="py-2">Total</td>
                      <td className="py-2 text-right tabular-nums">
                        {barberProductTotals.reduce((s, r) => s + r.qty, 0).toLocaleString('id-ID')}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        Rp {barberProductTotals.reduce((s, r) => s + r.total, 0).toLocaleString('id-ID')}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          <div className="card mt-4 overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-600">
                  <th className="text-left py-3 px-2">No. Transaksi</th>
                  <th className="text-left py-3 px-2">Waktu</th>
                  <th className="text-left py-3 px-2">Kasir</th>
                  {isBarbershop && <th className="text-left py-3 px-2">Barber</th>}
                  <th className="text-left py-3 px-2">Produk</th>
                  <th className="text-left py-3 px-2">Metode</th>
                  <th className="text-right py-3 px-2">Subtotal</th>
                  <th className="text-right py-3 px-2">Diskon</th>
                  <th className="text-right py-3 px-2">Pajak</th>
                  <th className="text-right py-3 px-2">Total</th>
                  <th className="w-32 py-3 px-2">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {filteredTxns.map((t) => (
                  <Fragment key={t.id}>
                    <tr className="border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50/50 dark:hover:bg-gray-800/50">
                      <td className="py-3 px-2 font-medium">{t.transaction_number}</td>
                      <td className="py-3 px-2 text-gray-700 dark:text-gray-300">{new Date(t.created_at).toLocaleString('id-ID')}</td>
                      <td className="py-3 px-2">{t.employees?.nama ?? '-'}</td>
                      {isBarbershop && <td className="py-3 px-2">{t.barber_id ? (barbers.find((b) => b.id === t.barber_id)?.nama ?? '-') : '-'}</td>}
                      <td className="py-3 px-2 text-sm text-gray-700 dark:text-gray-300 max-w-xs">
                        {t.transaction_items && t.transaction_items.length > 0
                          ? t.transaction_items
                              .map((item) => `${item.products?.name ?? '-'} ×${item.qty}`)
                              .join(', ')
                          : '-'}
                      </td>
                      <td className="py-3 px-2 capitalize">{t.payment_method === 'qris_cash' ? 'QRIS + Tunai' : t.payment_method}</td>
                      <td className="py-3 px-2 text-right tabular-nums">Rp {Number(t.subtotal).toLocaleString('id-ID')}</td>
                      <td className="py-3 px-2 text-right tabular-nums">Rp {Number(t.discount).toLocaleString('id-ID')}</td>
                      <td className="py-3 px-2 text-right tabular-nums">Rp {Number(t.tax).toLocaleString('id-ID')}</td>
                      <td className="py-3 px-2 text-right font-semibold tabular-nums">Rp {getBersihTotal(t).toLocaleString('id-ID')}</td>
                      <td className="py-3 px-2 text-right">
                        <button
                          type="button"
                          className="text-sm text-primary-600 hover:text-primary-700 font-medium mr-2"
                          onClick={() => toggle(t.id)}
                        >
                          {expanded[t.id] ? 'Tutup' : 'Detail'}
                        </button>
                        {canDeleteTxn && (
                          <button
                            type="button"
                            className="text-sm text-red-600 hover:text-red-700 font-medium"
                            onClick={() => setDeleteTarget(t)}
                          >
                            Hapus
                          </button>
                        )}
                      </td>
                    </tr>
                    {expanded[t.id] && (
                      <tr key={`${t.id}-detail`} className="bg-gray-50 dark:bg-gray-800/50">
                        <td colSpan={isBarbershop ? 11 : 10} className="p-0">
                          <div className="px-4 py-4 border-l-4 border-primary-500">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                              <div>
                                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-1">Pembayaran</p>
                                <p className="text-sm text-gray-800 dark:text-gray-200">
                                  {t.payment_method === 'cash' && t.cash_received != null
                                    ? `Tunai: diterima Rp ${Number(t.cash_received).toLocaleString('id-ID')}, kembalian Rp ${Number(t.change ?? 0).toLocaleString('id-ID')}`
                                    : t.payment_method === 'qris_cash'
                                    ? `Split QRIS + Tunai: QRIS Rp ${Number(t.qris_amount ?? 0).toLocaleString('id-ID')}, Tunai Rp ${Number(t.cash_amount ?? 0).toLocaleString('id-ID')}${Number(t.change ?? 0) > 0 ? ` (kembalian Rp ${Number(t.change).toLocaleString('id-ID')})` : ''}${Number(t.tip_amount ?? 0) > 0 ? `, tip Rp ${Number(t.tip_amount).toLocaleString('id-ID')} → ${t.tip_recipient?.nama ?? '-'}` : ''}`
                                    : (t.amount_paid != null && Number(t.amount_paid) > (t.total ?? 0))
                                    ? `Transfer/QRIS: dibayar Rp ${Number(t.amount_paid).toLocaleString('id-ID')}, tip Rp ${Number(t.tip_amount ?? 0).toLocaleString('id-ID')} → ${t.tip_recipient?.nama ?? '-'}`
                                    : 'Non-tunai (transfer/QRIS)'}
                                </p>
                              </div>
                              <div>
                                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-1">Total transaksi</p>
                                <p className="text-lg font-bold text-primary-600">Rp {getBersihTotal(t).toLocaleString('id-ID')}</p>
                              </div>
                            </div>
                            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">Item dibeli</p>
                            <table className="w-full text-sm border border-gray-200 dark:border-gray-600 rounded-lg overflow-hidden">
                              <thead>
                                <tr className="bg-gray-100 dark:bg-gray-700">
                                  <th className="text-left py-2 px-3">Produk</th>
                                  <th className="text-right py-2 px-3 w-20">Qty</th>
                                  <th className="text-right py-2 px-3">Harga satuan</th>
                                  <th className="text-right py-2 px-3">Diskon</th>
                                  <th className="text-right py-2 px-3">Total</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(t.transaction_items ?? []).map((it, idx) => (
                                  <tr key={idx} className="border-t border-gray-200 dark:border-gray-600">
                                    <td className="py-2 px-3">
                                      <span className="font-medium">{it.products?.name ?? '-'}</span>
                                      <span className="text-gray-500 dark:text-gray-400 ml-1">({it.products?.sku ?? '-'})</span>
                                    </td>
                                    <td className="py-2 px-3 text-right tabular-nums">{Number(it.qty)}</td>
                                    <td className="py-2 px-3 text-right tabular-nums">Rp {Number(it.unit_price).toLocaleString('id-ID')}</td>
                                    <td className="py-2 px-3 text-right tabular-nums">Rp {Number(it.discount).toLocaleString('id-ID')}</td>
                                    <td className="py-2 px-3 text-right font-medium tabular-nums">Rp {Number(it.total).toLocaleString('id-ID')}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-800/50">
                  <td className="py-3 px-2 font-semibold" colSpan={isBarbershop ? 5 : 4}>TOTAL</td>
                  <td className="py-3 px-2 text-right font-semibold tabular-nums">Rp {totals.subtotal.toLocaleString('id-ID')}</td>
                  <td className="py-3 px-2 text-right font-semibold tabular-nums">Rp {totals.discount.toLocaleString('id-ID')}</td>
                  <td className="py-3 px-2 text-right font-semibold tabular-nums">Rp {totals.tax.toLocaleString('id-ID')}</td>
                  <td className="py-3 px-2 text-right font-semibold tabular-nums">Rp {totals.total.toLocaleString('id-ID')}</td>
                  <td></td>
                </tr>
                <tr>
                  <td className="py-2 px-2 text-sm text-gray-600 dark:text-gray-400" colSpan={isBarbershop ? 10 : 9}>
                    Rekap metode bayar: {Object.entries(totals.byMethod).map(([k, v]) => `${k.toUpperCase()} Rp ${v.toLocaleString('id-ID')}`).join(' · ')}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={!!deleteTarget}
        title="Hapus transaksi"
        message={deleteTarget ? `Yakin hapus transaksi ${deleteTarget.transaction_number}? Data item dan arus kas terkait akan ikut terhapus.` : ''}
        onConfirm={handleDeleteTxnConfirm}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  )
}
