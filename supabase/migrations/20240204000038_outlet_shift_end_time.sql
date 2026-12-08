-- Tambah jam tutup shift per outlet untuk warning belum tutup shift

ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS shift_end_time TEXT NOT NULL DEFAULT '21:00';

COMMENT ON COLUMN outlets.shift_end_time IS 'Jam batas akhir shift (format HH:MM), digunakan untuk peringatan jika shift belum ditutup';
