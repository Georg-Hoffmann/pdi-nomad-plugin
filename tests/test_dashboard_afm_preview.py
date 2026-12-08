"""Dashboard display tests without a live NOMAD or Gwyddion instance."""

import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest

import numpy as np

path = Path(__file__).resolve().parents[1] / 'src/pdi_nomad_plugin/mbe/pdi_lab/afm_preview.py'
spec = importlib.util.spec_from_file_location('dashboard_afm_preview', path)
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class AfmPreviewTest(unittest.TestCase):
    def test_existing_reader_and_physical_units(self):
        header = (
            b'[Data Version]\r\nProgram=SPMLab\r\n'
            b'ResolutionX=2\r\nResolutionY=2\r\nDataOffset=256\r\n[Data]\r\n'
        )
        payload = header.ljust(256, b'\x00') + b'\x00' * 16
        channel = SimpleNamespace(
            data=np.array([[1e-9, 2e-9], [np.nan, 3e-9]]),
            xreal=2e-6, yreal=4e-6, si_unit_xy='m', si_unit_z='m',
        )

        def load(path, timeout):
            self.assertEqual(path.read_bytes(), payload)
            self.assertEqual(timeout, 30)
            return SimpleNamespace(channels={'Height': channel})

        result = preview.flt_preview(payload, load)
        self.assertEqual(result['x'], [0.5, 1.5])
        self.assertEqual(result['y'], [3.0, 1.0])
        self.assertEqual(result['z'], [[1.0, 2.0], [None, 3.0]])
        self.assertEqual(result['xy_unit'], 'µm')
        self.assertEqual(result['z_unit'], 'nm')
        with self.assertRaises(ValueError):
            preview.flt_preview(payload[:-1], load)
        with self.assertRaises(ValueError):
            preview.flt_preview(b'not an FLT', load)

    def test_subsampling_and_unknown_units(self):
        channel = SimpleNamespace(
            data=np.ones((600, 800)), xreal=2, yreal=3,
            si_unit_xy='V', si_unit_z='A',
        )
        result = preview.channel_preview('Signal', channel)
        self.assertEqual(result['stride'], 2)
        self.assertEqual(result['resolution'], [800, 600])
        self.assertEqual(len(result['z']), 300)
        self.assertEqual(result['xy_unit'], 'V')


if __name__ == '__main__':
    unittest.main()
