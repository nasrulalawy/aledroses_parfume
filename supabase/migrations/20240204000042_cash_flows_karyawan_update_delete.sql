-- Izinkan karyawan (kasir) mengubah dan menghapus arus kas di outlet sendiri

DROP POLICY IF EXISTS "Karyawan update cash_flows outlet" ON cash_flows;
CREATE POLICY "Karyawan update cash_flows outlet" ON cash_flows
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM profiles p
      JOIN employees e ON e.profile_id = p.id
      WHERE p.id = auth.uid() AND p.role = 'karyawan' AND e.outlet_id = cash_flows.outlet_id
    )
  );

DROP POLICY IF EXISTS "Karyawan delete cash_flows outlet" ON cash_flows;
CREATE POLICY "Karyawan delete cash_flows outlet" ON cash_flows
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM profiles p
      JOIN employees e ON e.profile_id = p.id
      WHERE p.id = auth.uid() AND p.role = 'karyawan' AND e.outlet_id = cash_flows.outlet_id
    )
  );
