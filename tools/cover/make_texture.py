"""Write static/cover/blue_1.png, the channel texture for the live front-page cover.

    python make_texture.py /path/to/blue_1.mat

The texture holds the magnitude of the blue_1 impulse response on element 1,
delay taps 60 to 299 across and time down. Each row is shifted by the delay
drift -phi_hat / (2 pi fc) that the library stores apart from h_hat, so the
arrivals wander as in the recording (and as in featured-background.png).
Time is then decimated by 2 (24.4 rows per second). Values are in dB relative to the 99.9th percentile, mapped from
-30..0 dB to 0..255. static/js/cover-live.js reads the delay crop, the row
rate and the duration from constants that must match this script.
"""
import sys
from pathlib import Path

import h5py
import numpy as np
from PIL import Image

TAPS = slice(60, 300)
DECIMATE = 2
FLOOR_DB = -30.0

f = h5py.File(sys.argv[1], "r")
h = f["h_hat"][:, 0, :]  # HDF5 axes: time, element, delay
x = np.abs(h["real"] + 1j * h["imag"])
fc, fs_delay, fs_time = (f[k][0, 0] for k in ("params/fc", "params/fs_delay", "params/fs_time"))
phi = f["phi_hat"][:, 0]  # sampled at fs_delay
phi_rows = np.interp(np.arange(x.shape[0]) / fs_time, np.arange(phi.size) / fs_delay, phi)
drift = -phi_rows / (2 * np.pi * fc) * fs_delay  # [taps]
taps = np.arange(x.shape[1])
x = np.stack([np.interp(taps, taps + d, row, left=0, right=0) for row, d in zip(x, drift)])
x = x[:, TAPS]
x = x[: x.shape[0] // DECIMATE * DECIMATE].reshape(-1, DECIMATE, x.shape[1]).mean(1)
db = 20 * np.log10(x / np.percentile(x, 99.9) + 1e-12)
v = np.clip((db - FLOOR_DB) / -FLOOR_DB, 0, 1)
out = Path(__file__).resolve().parents[2] / "static" / "cover" / "blue_1.png"
Image.fromarray(np.round(v * 255).astype(np.uint8)).save(out, optimize=True)
fs = fs_time / DECIMATE
print(f"{out}: {v.shape[1]} taps x {v.shape[0]} rows, {fs} rows/s, {v.shape[0] / fs:.2f} s")
