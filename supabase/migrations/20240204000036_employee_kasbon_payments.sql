-- Fitur pembayaran / pelunasan kasbon karyawan

-- 1. Tambah kolom paid_amount pada employee_kasbon
ALTER TABLE employee_kasbon
  ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0);

-- 2. Tabel riwayat pembayaran kasbon karyawan
CREATE TABLE IF NOT EXISTS employee_kasbon_payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  outlet_id UUID NOT NULL REFERENCES outlets(id) ON DELETE RESTRICT,
  kasbon_id UUID NOT NULL REFERENCES employee_kasbon(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  amount NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL DEFAULT 'tunai' CHECK (payment_method IN ('tunai', 'transfer', 'potong_gaji')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_employee_kasbon_payments_outlet_id ON employee_kasbon_payments(outlet_id);
CREATE INDEX IF NOT EXISTS idx_employee_kasbon_payments_kasbon_id ON employee_kasbon_payments(kasbon_id);
CREATE INDEX IF NOT EXISTS idx_employee_kasbon_payments_employee_id ON employee_kasbon_payments(employee_id);
CREATE INDEX IF NOT EXISTS idx_employee_kasbon_payments_created_at ON employee_kasbon_payments(created_at);

ALTER TABLE employee_kasbon_payments ENABLE ROW LEVEL SECURITY;

-- Super admin: semua akses
DROP POLICY IF EXISTS "Super admin all employee_kasbon_payments" ON employee_kasbon_payments;
CREATE POLICY "Super admin all employee_kasbon_payments" ON employee_kasbon_payments
  FOR ALL USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'super_admin'));

-- Manager: baca/tambah/edit/hapus pembayaran kasbon outlet sendiri
DROP POLICY IF EXISTS "Manager read employee_kasbon_payments outlet" ON employee_kasbon_payments;
CREATE POLICY "Manager read employee_kasbon_payments outlet" ON employee_kasbon_payments
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM profiles p JOIN employees e ON e.profile_id = p.id WHERE p.id = auth.uid() AND p.role = 'manager' AND e.outlet_id = employee_kasbon_payments.outlet_id)
  );
DROP POLICY IF EXISTS "Manager insert employee_kasbon_payments" ON employee_kasbon_payments;
CREATE POLICY "Manager insert employee_kasbon_payments" ON employee_kasbon_payments
  FOR INSERT WITH CHECK (
    EXISTS (SELECT 1 FROM profiles p JOIN employees e ON e.profile_id = p.id WHERE p.id = auth.uid() AND p.role = 'manager' AND e.outlet_id = employee_kasbon_payments.outlet_id)
  );
DROP POLICY IF EXISTS "Manager update delete employee_kasbon_payments" ON employee_kasbon_payments;
CREATE POLICY "Manager update delete employee_kasbon_payments" ON employee_kasbon_payments
  FOR ALL USING (
    EXISTS (SELECT 1 FROM profiles p JOIN employees e ON e.profile_id = p.id WHERE p.id = auth.uid() AND p.role = 'manager' AND e.outlet_id = employee_kasbon_payments.outlet_id)
  );

-- Karyawan: baca dan tambah pembayaran kasbon outlet sendiri
DROP POLICY IF EXISTS "Karyawan read employee_kasbon_payments outlet" ON employee_kasbon_payments;
CREATE POLICY "Karyawan read employee_kasbon_payments outlet" ON employee_kasbon_payments
  FOR SELECT USING (
    outlet_id = (SELECT outlet_id FROM employees WHERE profile_id = auth.uid())
  );
DROP POLICY IF EXISTS "Karyawan insert employee_kasbon_payments outlet" ON employee_kasbon_payments;
CREATE POLICY "Karyawan insert employee_kasbon_payments outlet" ON employee_kasbon_payments
  FOR INSERT WITH CHECK (
    EXISTS (SELECT 1 FROM profiles p JOIN employees e ON e.profile_id = p.id WHERE p.id = auth.uid() AND p.role = 'karyawan' AND e.outlet_id = employee_kasbon_payments.outlet_id)
  );

-- 3. RPC atomik untuk membayar kasbon karyawan
CREATE OR REPLACE FUNCTION public.pay_employee_kasbon(
  p_kasbon_id UUID,
  p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'tunai',
  p_notes TEXT DEFAULT NULL,
  p_created_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_kasbon RECORD;
  v_remaining NUMERIC(15,2);
  v_payment_id UUID;
  v_emp_nama TEXT;
  v_method_label TEXT;
BEGIN
  v_role := public.user_role();
  IF v_role NOT IN ('super_admin', 'manager', 'karyawan') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Anda tidak memiliki akses untuk membayar kasbon.');
  END IF;

  IF p_kasbon_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ID kasbon wajib diisi.');
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Nominal pembayaran harus lebih dari 0.');
  END IF;

  IF p_payment_method NOT IN ('tunai', 'transfer', 'potong_gaji') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Metode pembayaran tidak valid.');
  END IF;

  SELECT * INTO v_kasbon
  FROM employee_kasbon
  WHERE id = p_kasbon_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Data kasbon tidak ditemukan.');
  END IF;

  IF v_role IN ('manager', 'karyawan') AND v_kasbon.outlet_id <> public.my_outlet_id() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Kasbon bukan dari outlet Anda.');
  END IF;

  v_remaining := v_kasbon.amount - COALESCE(v_kasbon.paid_amount, 0);
  IF v_remaining <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Kasbon ini sudah lunas.');
  END IF;

  IF p_amount > v_remaining THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Nominal pembayaran melebihi sisa kasbon.');
  END IF;

  INSERT INTO employee_kasbon_payments (
    outlet_id,
    kasbon_id,
    employee_id,
    amount,
    payment_method,
    notes,
    created_at
  ) VALUES (
    v_kasbon.outlet_id,
    v_kasbon.id,
    v_kasbon.employee_id,
    p_amount,
    p_payment_method,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    COALESCE(p_created_at, NOW())
  )
  RETURNING id INTO v_payment_id;

  UPDATE employee_kasbon
  SET paid_amount = COALESCE(paid_amount, 0) + p_amount
  WHERE id = v_kasbon.id;

  IF p_payment_method IN ('tunai', 'transfer') THEN
    SELECT nama INTO v_emp_nama FROM employees WHERE id = v_kasbon.employee_id;
    v_method_label := CASE p_payment_method
      WHEN 'tunai' THEN 'Tunai'
      WHEN 'transfer' THEN 'Transfer'
      ELSE p_payment_method
    END;

    INSERT INTO cash_flows (
      outlet_id,
      type,
      category,
      amount,
      description,
      reference_type,
      reference_id,
      created_at
    ) VALUES (
      v_kasbon.outlet_id,
      'in',
      'kasbon_karyawan',
      p_amount,
      'Pembayaran Kasbon - ' || COALESCE(v_emp_nama, '-') || ' (' || v_method_label || ')',
      'employee_kasbon_payment',
      v_payment_id,
      COALESCE(p_created_at, NOW())
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'payment_id', v_payment_id,
    'paid_amount', COALESCE(v_kasbon.paid_amount, 0) + p_amount,
    'remaining', v_remaining - p_amount
  );
END;
$$;

COMMENT ON TABLE employee_kasbon_payments IS 'Riwayat pembayaran/cicilan kasbon karyawan';
