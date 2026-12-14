-- RPC untuk menghapus kasbon karyawan beserta riwayat pembayaran dan arus kas terkait

CREATE OR REPLACE FUNCTION public.delete_employee_kasbon(p_kasbon_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_kasbon RECORD;
BEGIN
  v_role := public.user_role();
  IF v_role NOT IN ('super_admin', 'manager', 'karyawan') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Anda tidak memiliki akses untuk menghapus kasbon.');
  END IF;

  IF p_kasbon_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ID kasbon wajib diisi.');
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

  -- Hapus arus kas pembayaran kasbon terkait
  DELETE FROM cash_flows
  WHERE reference_type = 'employee_kasbon_payment'
    AND reference_id IN (
      SELECT id FROM employee_kasbon_payments WHERE kasbon_id = p_kasbon_id
    );

  -- Hapus arus kas kasbon terkait
  DELETE FROM cash_flows
  WHERE reference_type = 'employee_kasbon'
    AND reference_id = p_kasbon_id;

  -- Hapus kasbon (cascade ke employee_kasbon_payments)
  DELETE FROM employee_kasbon WHERE id = p_kasbon_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;
