import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuthContext } from '@/contexts/AuthContext'
import { useOutlet } from '@/contexts/OutletContext'
import type { Attendance, Employee } from '@/types/database'

interface AttendanceWithEmployee extends Attendance {
  employees?: { nama: string }
}

type DayRow = {
  employee_id: string
  nama: string
  attendance: AttendanceWithEmployee | null
}

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function localMonthStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function monthDateBounds(month: string) {
  const [y, m] = month.split('-').map(Number)
  const lastDay = new Date(y, m, 0).getDate()
  return { start: `${month}-01`, end: `${month}-${String(lastDay).padStart(2, '0')}` }
}

export function AttendancePage() {
  const { profile, refetchProfile } = useAuthContext()
  const { outletId, isSuperAdmin, loading: outletLoading } = useOutlet()
  const [attendances, setAttendances] = useState<AttendanceWithEmployee[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [filterDate, setFilterDate] = useState(() => localDateStr())
  const [filterMonth, setFilterMonth] = useState(() => localMonthStr())
  const [view, setView] = useState<'day' | 'month'>('day')
  const [myTodayRecord, setMyTodayRecord] = useState<Attendance | null>(null)
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const today = localDateStr()

  useEffect(() => {
    if (!profile?.employee_id) return
    void supabase
      .from('attendances')
      .select('*')
      .eq('employee_id', profile.employee_id)
      .eq('date', today)
      .maybeSingle()
      .then(({ data }) => setMyTodayRecord(data as Attendance | null))
  }, [profile?.employee_id, today])

  useEffect(() => {
    if (profile?.role !== 'karyawan' || profile.employee_id || !profile.id) return
    void supabase.rpc('sync_my_employee_link').then(({ data }) => {
      if ((data as { ok?: boolean } | null)?.ok) void refetchProfile()
    })
  }, [profile?.id, profile?.employee_id, profile?.role, refetchProfile])

  useEffect(() => {
    if (!outletId) return
    void supabase
      .from('employees')
      .select('id, nama')
      .eq('outlet_id', outletId)
      .eq('is_active', true)
      .order('nama')
      .then(({ data }) => setEmployees((data as Employee[]) ?? []))
  }, [outletId])

  const fetchAttendances = useCallback(async () => {
    if (!outletId) return
    setLoading(true)
    setFetchError(null)
    const base =
      view === 'day'
        ? supabase
            .from('attendances')
            .select('*, employees(nama)')
            .eq('outlet_id', outletId)
            .eq('date', filterDate)
            .order('check_in')
        : (() => {
            const { start, end } = monthDateBounds(filterMonth)
            return supabase
              .from('attendances')
              .select('*, employees(nama)')
              .eq('outlet_id', outletId)
              .gte('date', start)
              .lte('date', end)
              .order('date', { ascending: false })
          })()

    const { data, error } = await base
    if (error) {
      const fallback =
        view === 'day'
          ? await supabase
              .from('attendances')
              .select('*')
              .eq('outlet_id', outletId)
              .eq('date', filterDate)
              .order('check_in')
          : await (() => {
              const { start, end } = monthDateBounds(filterMonth)
              return supabase
                .from('attendances')
                .select('*')
                .eq('outlet_id', outletId)
                .gte('date', start)
                .lte('date', end)
                .order('date', { ascending: false })
            })()
      if (fallback.error) {
        setFetchError(fallback.error.message)
        setAttendances([])
      } else {
        setAttendances((fallback.data as AttendanceWithEmployee[]) ?? [])
      }
    } else {
      setAttendances((data as AttendanceWithEmployee[]) ?? [])
    }
    setLoading(false)
  }, [outletId, view, filterDate, filterMonth])

  useEffect(() => {
    if (!outletId) {
      setLoading(false)
      return
    }
    void fetchAttendances()
  }, [outletId, fetchAttendances])

  async function fetchDayAttendances() {
    await fetchAttendances()
  }

  async function refreshMyToday() {
    if (!profile?.employee_id) return
    const { data } = await supabase
      .from('attendances')
      .select('*')
      .eq('employee_id', profile.employee_id)
      .eq('date', today)
      .maybeSingle()
    setMyTodayRecord(data as Attendance | null)
  }

  async function handleCheckIn(employeeId: string) {
    if (!outletId) return
    setUpdatingId(employeeId)
    const now = new Date().toISOString()
    const { error } = await supabase.from('attendances').upsert(
      { outlet_id: outletId, employee_id: employeeId, date: filterDate, check_in: now, status: 'hadir' },
      { onConflict: 'employee_id,date' }
    )
    setUpdatingId(null)
    if (error) alert(`Check-in gagal: ${error.message}`)
    else void fetchDayAttendances()
  }

  async function handleCheckOut(employeeId: string) {
    setUpdatingId(employeeId)
    const now = new Date().toISOString()
    const { error } = await supabase
      .from('attendances')
      .update({ check_out: now })
      .eq('employee_id', employeeId)
      .eq('date', filterDate)
    setUpdatingId(null)
    if (error) alert(`Check-out gagal: ${error.message}`)
    else void fetchDayAttendances()
  }

  async function handleSelfCheckIn() {
    if (!profile?.employee_id || !outletId) {
      alert('Anda belum terhubung ke data karyawan. Minta admin mengaitkan akun Anda di menu Karyawan, lalu refresh halaman.')
      return
    }
    setUpdatingId(profile.employee_id)
    const now = new Date().toISOString()
    const { error } = await supabase.from('attendances').upsert(
      { outlet_id: outletId, employee_id: profile.employee_id, date: today, check_in: now, status: 'hadir' },
      { onConflict: 'employee_id,date' }
    )
    setUpdatingId(null)
    if (error) alert(`Check-in gagal: ${error.message}`)
    else {
      await refreshMyToday()
      if (filterDate === today) void fetchDayAttendances()
    }
  }

  async function handleSelfCheckOut() {
    if (!profile?.employee_id) return
    setUpdatingId(profile.employee_id)
    const now = new Date().toISOString()
    const { error } = await supabase
      .from('attendances')
      .update({ check_out: now })
      .eq('employee_id', profile.employee_id)
      .eq('date', today)
    setUpdatingId(null)
    if (error) alert(`Check-out gagal: ${error.message}`)
    else {
      await refreshMyToday()
      if (filterDate === today) void fetchDayAttendances()
    }
  }

  const dayRows: DayRow[] = employees.map((emp) => {
    const att = attendances.find((a) => a.employee_id === emp.id)
    return { employee_id: emp.id, nama: emp.nama, attendance: att ?? null }
  })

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
        Gunakan dropdown <strong>Outlet</strong> di header untuk melihat absensi outlet tersebut.
      </p>
    </div>
  )
  if (loading) return <div>Memuat...</div>

  return (
    <div>
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Absensi</h1>
      {profile?.role === 'karyawan' && !profile.employee_id && (
        <p className="mt-2 text-sm text-amber-600">
          Akun belum terhubung ke data karyawan. Check-in mandiri tidak tersedia sampai admin mengaitkan profil Anda.
        </p>
      )}
      {profile?.employee_id && (
        <div className="card mt-4 flex gap-2 flex-wrap items-center">
          <span>Hari ini ({today}):</span>
          {!myTodayRecord?.check_in ? (
            <button type="button" className="btn-primary" onClick={handleSelfCheckIn} disabled={!!updatingId}>
              Check-in
            </button>
          ) : !myTodayRecord?.check_out ? (
            <button type="button" className="btn-secondary" onClick={handleSelfCheckOut} disabled={!!updatingId}>
              Check-out
            </button>
          ) : (
            <span className="text-green-600">Sudah check-in & check-out</span>
          )}
        </div>
      )}
      <div className="card mt-4 flex gap-4 flex-wrap">
        <button type="button" className={view === 'day' ? 'btn-primary' : 'btn-secondary'} onClick={() => setView('day')}>Per Hari</button>
        <button type="button" className={view === 'month' ? 'btn-primary' : 'btn-secondary'} onClick={() => setView('month')}>Per Bulan</button>
        {view === 'day' && <input type="date" value={filterDate} onChange={(e) => setFilterDate(e.target.value)} className="input w-40" />}
        {view === 'month' && <input type="month" value={filterMonth} onChange={(e) => setFilterMonth(e.target.value)} className="input w-40" />}
      </div>
      {fetchError && (
        <p className="mt-4 text-sm text-red-600">Gagal memuat absensi: {fetchError}</p>
      )}
      <div className="card mt-4 overflow-x-auto">
        {view === 'day' ? (
          <>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">Tanggal: {filterDate}. Klik Check-in/Check-out untuk mencatat absensi karyawan.</p>
            <table className="w-full">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-600">
                  <th className="text-left py-2">Nama</th>
                  <th className="text-left py-2">Check-in</th>
                  <th className="text-left py-2">Check-out</th>
                  <th className="text-left py-2">Status</th>
                  <th className="text-left py-2">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {employees.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-gray-500">
                      Tidak ada karyawan aktif di outlet ini.
                    </td>
                  </tr>
                )}
                {dayRows.map((row) => {
                  const a = row.attendance
                  const isUpdating = updatingId === row.employee_id
                  return (
                    <tr key={row.employee_id} className="border-b border-gray-100 dark:border-gray-700">
                      <td className="py-2 font-medium">{row.nama}</td>
                      <td className="py-2">{a?.check_in ? new Date(a.check_in).toLocaleTimeString('id-ID') : '-'}</td>
                      <td className="py-2">{a?.check_out ? new Date(a.check_out).toLocaleTimeString('id-ID') : '-'}</td>
                      <td className="py-2">{a?.status ?? '-'}</td>
                      <td className="py-2">
                        {!a?.check_in ? (
                          <button type="button" className="btn-primary text-sm py-1 px-2" onClick={() => handleCheckIn(row.employee_id)} disabled={isUpdating}>
                            {isUpdating ? '...' : 'Check-in'}
                          </button>
                        ) : !a?.check_out ? (
                          <button type="button" className="btn-secondary text-sm py-1 px-2" onClick={() => handleCheckOut(row.employee_id)} disabled={isUpdating}>
                            {isUpdating ? '...' : 'Check-out'}
                          </button>
                        ) : (
                          <span className="text-green-600 text-sm">Selesai</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-gray-200 dark:border-gray-600">
                <th className="text-left py-2">Tanggal</th>
                <th className="text-left py-2">Nama</th>
                <th className="text-left py-2">Check-in</th>
                <th className="text-left py-2">Check-out</th>
                <th className="text-left py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {attendances.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-gray-500">
                    Tidak ada absensi pada bulan {filterMonth}.
                  </td>
                </tr>
              )}
              {attendances.map((a) => (
                <tr key={a.id} className="border-b border-gray-100 dark:border-gray-700">
                  <td className="py-2">{a.date}</td>
                  <td className="py-2">{(a as AttendanceWithEmployee).employees?.nama ?? employees.find((e) => e.id === a.employee_id)?.nama ?? '-'}</td>
                  <td className="py-2">{a.check_in ? new Date(a.check_in).toLocaleTimeString('id-ID') : '-'}</td>
                  <td className="py-2">{a.check_out ? new Date(a.check_out).toLocaleTimeString('id-ID') : '-'}</td>
                  <td className="py-2">{a.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
