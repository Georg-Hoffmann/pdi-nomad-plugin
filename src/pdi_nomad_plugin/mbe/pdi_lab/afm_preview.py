"""Read-only dashboard preview using the installed Gwyddion reader."""

import re
from pathlib import Path
from tempfile import TemporaryDirectory

MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 4_000_000


def validate_flt(payload):
    # Reject other formats and unreasonable dimensions before calling Gwyddion.
    header = bytes(payload[:65536]).split(b'\r\n[Data]\r\n', 1)
    if len(header) != 2 or not header[0].startswith(
        b'[Data Version]\r\nProgram=SPMLab\r\n'
    ):
        raise ValueError('Expected an SPMLab FLT file')
    values = {}
    for key in (b'ResolutionX', b'ResolutionY', b'DataOffset'):
        matches = re.findall(rb'(?m)^' + key + rb'=[ \t]*(\d+)[ \t]*\r?$', header[0])
        if len(matches) != 1 or len(matches[0]) > 9:
            raise ValueError('Missing or ambiguous FLT dimensions/offset')
        values[key] = int(matches[0])
    nx, ny, offset = (values[k] for k in (b'ResolutionX', b'ResolutionY', b'DataOffset'))
    if (
        not nx or not ny or nx * ny > MAX_PIXELS
        or offset < len(header[0]) + len(b'\r\n[Data]\r\n')
        or offset + 4 * nx * ny != len(payload)
    ):
        raise ValueError('Unsupported FLT dimensions or file length')
    return nx, ny


def channel_preview(name, channel):
    import numpy as np

    source = np.asarray(channel.data)
    if source.ndim != 2 or not source.size or source.size > MAX_PIXELS:
        raise ValueError('Unsupported AFM image dimensions')
    ny, nx = source.shape
    xreal, yreal = float(channel.xreal), float(channel.yreal)
    if not (np.isfinite(xreal) and np.isfinite(yreal) and xreal > 0 and yreal > 0):
        raise ValueError('Invalid AFM scan dimensions')
    xyunit = str(channel.si_unit_xy or '')
    zunit = str(channel.si_unit_z or '')
    xyfactor = 1e6 if xyunit == 'm' else 1
    zfactor = 1e9 if zunit == 'm' else 1
    stride = max(1, (max(nx, ny) + 511) // 512)
    data = source[::stride, ::stride] * zfactor
    valid = np.isfinite(data)
    if not valid.any():
        raise ValueError('AFM channel contains no finite preview values')
    # Pixel centers, with original Gwyddion row orientation preserved.
    return {
        'name': str(name),
        'x': ((np.arange(0, nx, stride) + 0.5) * xreal / nx * xyfactor).tolist(),
        'y': ((ny - 0.5 - np.arange(0, ny, stride)) * yreal / ny * xyfactor).tolist(),
        'z': np.where(valid, data, None).tolist(),
        'xy_unit': 'µm' if xyunit == 'm' else xyunit,
        'z_unit': 'nm' if zunit == 'm' else zunit,
        'resolution': [nx, ny],
        'stride': stride,
    }


def flt_preview(payload, loader=None):
    if len(payload) > MAX_BYTES:
        raise ValueError('FLT exceeds preview size limit')
    nx, ny = validate_flt(payload)
    if loader is None:
        from gwyddionpy import load as loader

    # Only the submitted bytes are read: no NOMAD paths or upload identifiers.
    with TemporaryDirectory(prefix='pdi-afm-') as directory:
        path = Path(directory) / 'scan.flt'
        path.write_bytes(payload)
        scan = loader(path, timeout=30)
        channels = list(scan.channels.items())
        if len(channels) != 1:
            raise ValueError('Expected exactly one channel in an SPMLab FLT')
        name, channel = channels[0]
        if channel.data.shape != (ny, nx):
            raise ValueError('Reader dimensions do not match FLT header')
        return channel_preview(name, channel)
