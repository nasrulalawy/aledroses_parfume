-- 1. Dukungan backdate pada record_stock_in
CREATE OR REPLACE FUNCTION public.record_stock_in(
  p_outlet_id UUID,
  p_product_id UUID,
  p_quantity NUMERIC,
  p_unit_cost NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_created_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_movement_id UUID;
  v_old_stock NUMERIC;
  v_old_cost NUMERIC;
  v_new_stock NUMERIC;
  v_new_cost NUMERIC;
  v_cost NUMERIC;
  v_is_service BOOLEAN;
BEGIN
  SELECT stock, COALESCE(cost, 0), COALESCE(is_service, false) INTO v_old_stock, v_old_cost, v_is_service
  FROM products
  WHERE id = p_product_id AND outlet_id = p_outlet_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produk tidak ditemukan atau bukan milik outlet ini.';
  END IF;

  IF v_is_service THEN
    RAISE EXCEPTION 'Produk jasa tidak dapat dicatat barang masuk / stok.';
  END IF;

  v_cost := COALESCE(p_unit_cost, 0);
  v_new_stock := v_old_stock + p_quantity;
  IF v_new_stock <= 0 THEN
    v_new_cost := v_cost;
  ELSE
    v_new_cost := (v_old_cost * v_old_stock + v_cost * p_quantity) / v_new_stock;
  END IF;

  INSERT INTO stock_movements (outlet_id, product_id, type, quantity, unit_cost, notes, created_by, created_at)
  VALUES (p_outlet_id, p_product_id, 'in', p_quantity, NULLIF(p_unit_cost, 0), p_notes, auth.uid(), COALESCE(p_created_at, NOW()))
  RETURNING id INTO v_movement_id;

  UPDATE products
  SET stock = v_new_stock, cost = v_new_cost, updated_at = NOW()
  WHERE id = p_product_id;

  RETURN v_movement_id;
END;
$$;

-- 2. RPC untuk edit nominal / tanggal / keterangan kasbon karyawan beserta sinkronisasi cash_flows
CREATE OR REPLACE FUNCTION public.update_employee_kasbon(
  p_kasbon_id UUID,
  p_amount NUMERIC,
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
  v_paid NUMERIC(15,2);
BEGIN
  v_role := public.user_role();
  IF v_role NOT IN ('super_admin', 'manager', 'karyawan') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Anda tidak memiliki akses untuk mengubah kasbon.');
  END IF;

  IF p_kasbon_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ID kasbon wajib diisi.');
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Nominal kasbon harus lebih dari 0.');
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

  v_paid := COALESCE(v_kasbon.paid_amount, 0);
  IF p_amount < v_paid THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Nominal baru tidak boleh lebih kecil dari jumlah yang sudah dibayar.');
  END IF;

  UPDATE employee_kasbon
  SET
    amount = p_amount,
    notes = NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    created_at = COALESCE(p_created_at, created_at)
  WHERE id = p_kasbon_id;

  UPDATE cash_flows
  SET
    amount = p_amount,
    created_at = COALESCE(p_created_at, created_at)
  WHERE reference_type = 'employee_kasbon'
    AND reference_id = p_kasbon_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;
