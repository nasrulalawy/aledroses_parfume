-- Khusus super_admin yang boleh mengubah atau menghapus data cash_flows

DROP POLICY IF EXISTS "Karyawan update cash_flows outlet" ON cash_flows;
DROP POLICY IF EXISTS "Karyawan delete cash_flows outlet" ON cash_flows;
DROP POLICY IF EXISTS "Manager update delete cash_flows outlet" ON cash_flows;
DROP POLICY IF EXISTS "Manager delete cash_flows outlet" ON cash_flows;
