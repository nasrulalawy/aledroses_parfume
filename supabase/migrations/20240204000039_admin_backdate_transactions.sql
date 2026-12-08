-- Izinkan super_admin menginput transaksi (termasuk backdate) atas nama karyawan di outlet mana pun

CREATE OR REPLACE FUNCTION public.check_transaction_insert_employee()
RETURNS TRIGGER AS $$
DECLARE
  allowed BOOLEAN;
BEGIN
  IF public.user_role() = 'super_admin' THEN
    IF NEW.employee_id IS NULL THEN
      RAISE EXCEPTION 'Karyawan/kasir transaksi wajib dipilih.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  SELECT (
    NEW.employee_id IS NOT NULL
    AND (
      NEW.employee_id = (SELECT employee_id FROM public.profiles WHERE id = auth.uid() LIMIT 1)
      OR NEW.employee_id = (SELECT id FROM public.employees WHERE profile_id = auth.uid() LIMIT 1)
    )
  ) INTO allowed;
  IF NOT COALESCE(allowed, FALSE) THEN
    RAISE EXCEPTION 'Transaksi hanya boleh untuk karyawan Anda sendiri. Pastikan akun terhubung ke data karyawan (menu Karyawan → Edit → Outlet).'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP POLICY IF EXISTS "Insert transaction_items" ON transaction_items;
CREATE POLICY "Insert transaction_items" ON transaction_items
  FOR INSERT WITH CHECK (
    public.user_role() = 'super_admin'
    OR EXISTS (
      SELECT 1 FROM transactions t
      WHERE t.id = transaction_items.transaction_id
      AND t.employee_id = public.my_employee_id()
    )
  );
