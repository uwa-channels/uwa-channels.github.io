---
title: "Channel and noise file formats"
linkTitle: "Channel and noise file formats"
weight: 1
description: >
  Specification of the required and optional fields in the channel and noise .mat files, including the impulse response, phase/delay tracking, and metadata formats.
cascade:
  - type: "docs"
---

Save channel and noise `.mat` files with these flags:

* `-v7.3` to support large variables and the `HDF5` file format.
* `-nocompression` to speed up loading.

The Python loaders `load_channel` and `load_noise` also read MAT v5 files, but files you distribute should be saved with `-v7.3 -nocompression`.

## Required fields

Each channel `.mat` file must include these variables:

### `h_hat`

* **Type**: Multi-dimensional complex tensor.
* **Dimensions**: `[delay, receiver, time]`
* **Units**:
  * Delay axis: sampled at `params.fs_delay` [Hz], denoted $f_s = 1/T_s$
  * Time axis: sampled at `params.fs_time` [Hz]
  * Amplitude: complex baseband impulse response (unitless)
* **Description**: The estimated time-varying channel impulse response (TVIR) as a function of delay $\tau$ and time $t$. When delay tracking is used, this is the drift-free response $\hat{\underline{h}}(\tau, t)$; otherwise it is the drifting response $\hat{h}(\tau, t)$. For a given receiver and time index $n$, the slice along the delay axis is the channel vector $\hat{\underline{\mathbf{h}}}[n]$, or $\hat{\mathbf{h}}[n]$ in the drifting case.
* **Normalization**: `h_hat` is scaled so that a passband signal of unit power, in the band the channel was estimated in and replayed through all $M$ receivers in the file over the full length of the channel, gives output powers that sum to $M$. `replay` does not rescale its output, so `h_hat` alone sets this power. Each receiver keeps its measured power relative to the others, so a subset selected with `array_index` need not give a proportional share of $M$. A short replay need not give $M$ either, because it sees only part of the fading.

  The estimate is made at $N_s = f_s/R$ samples per symbol, where $R$ is the symbol rate, so its response is confined to the signal band, a fraction $1/N_s$ of the delay band. The criterion then fixes the energy of the taps. Let $\hat h_m[l, n]$ be tap $l$ of receiver $m$ at time index $n$, with $N_\tau$ taps and $N_t$ time samples. Averaged over time, the energy summed over all taps and receivers is

  $$\frac{1}{N_t}\sum_{n=0}^{N_t-1}\sum_{m=0}^{M-1}\sum_{l=0}^{N_\tau-1}\left|\hat h_m[l, n]\right|^2 = \frac{M}{N_s}$$

  `meta.nsd` stores $N_s$. When it is absent, $N_s = 2$. This is the value the [estimate](https://github.com/uwa-channels/estimate) example uses and the value in every released file, so the released energies equal $M/2$. In MATLAB, check the normalization with

  ```matlab
  sum(abs(h_hat).^2, 'all') / size(h_hat, 3)   % must equal size(h_hat, 2) / meta.nsd
  ```

  In Python, `h5py` reports the axes of `h_hat` in reverse order, `[time, receiver, delay]`.

### `params`

A structure with the following scalar fields:

| Field | Type | Unit | Description |
|-------|------|------|-------------|
| `fs_delay` | scalar | Hz | Sampling rate $f_s$ along the delay axis. |
| `fs_time` | scalar | Hz | Sampling rate along the time axis. |
| `fc` | scalar | Hz | Center frequency $f_c$ of the signal used during channel estimation. |

### `version`

* **Type**: Numeric scalar.
* **Description**: Dataset format version number (currently `1.0`). `replay` rejects files with a version below `1.0`.

## Phase/delay tracking fields (optional)

`phi_hat`, `theta_hat`, and `f_resamp` may coexist; `replay` and `unpack` apply them according to the following precedence:

* If none of the three is present, no Doppler correction is applied.
* `phi_hat` takes precedence over `theta_hat`: if `phi_hat` is present, it is used and `theta_hat` is ignored; if only `theta_hat` is present, it is used instead.
* `f_resamp` (see [Optional fields](#optional-fields)) applies whether or not either of them is present. `replay` and `unpack` combine it with `phi_hat` into one delay drift. With `theta_hat`, or with neither field, the ramp of `f_resamp` is the whole delay drift, and `theta_hat` changes only the phase.

The estimation scripts normally save just one phase field: `phi_hat` when delay tracking is enabled, or `theta_hat` otherwise. The `phi_hat` field describes both phase rotation and delay drift, so it takes precedence when both fields are present.

### `phi_hat` (delay tracking)

* **Type**: Numeric matrix, size `[receiver, time]`
* **Units**: Radians
* **Sampling rate**: `params.fs_delay`
* **Description**: The phase estimate $\hat\varphi(nT_s)$, a time-varying phase that encodes *both* phase rotation and delay drift. In this mode, `h_hat` holds the drift-free response $\hat{\underline{h}}(\tau, t)$. Let $\Delta\tau$ denote the delay drift common to all propagation paths. It is related to the phase by

  $$\hat\varphi(nT_s) = -2\pi f_c\, \Delta\tau(nT_s)$$

  `phi_hat` is on the clock of the transmitter. What is sent at $nT_s$ arrives at $nT_s + \Delta\tau(nT_s)$. The estimation reads the recording at these instants and removes the phase, so it resamples the passband recording by the factor $1 - \hat\varphi'(t)/(2\pi f_c)$, which changes with time.

  `replay` does the inverse. It first reinserts the phase, multiplying the drift-free signal by $e^{j\hat\varphi(nT_s)}$ to obtain the signal $\bar y_{\text{r}}(nT_s)$. It then puts each sample at the instant it arrives,

  $$\bar v_{\text{r}}\left(nT_s - \frac{\hat\varphi(nT_s)}{2\pi f_c}\right) = \bar y_{\text{r}}(nT_s)$$

  and reads $\bar v_{\text{r}}$ on the uniform grid by spline interpolation. A ramp $\hat\varphi(t) = 2\pi f_c\,(1 - f)\,t$ therefore gives the same output as `f_resamp` $= f$.

  `unpack` gives the response on the same clock, that of the receiver. For the time $t$ of a snapshot, it finds the instant $s$ of the file that arrives then,

  $$s - \frac{\hat\varphi(s)}{2\pi f_c} = t$$

  by interpolation with the two axes exchanged, and takes `h_hat` and `phi_hat` at $s$. The snapshot is $\hat{\underline{h}}(\tau + s - t,\, s)\, e^{j\hat\varphi(s)}$. Its taps are moved by the drift $s - t = \hat\varphi(s)/(2\pi f_c)$ and rotated by the phase. A ramp of `phi_hat` therefore unpacks as `f_resamp` does. Before the first instant of the file arrives and after the last one, `phi_hat` and `h_hat` keep their values there.

  The delay represented by `phi_hat` accumulates over the recording and can reach hundreds of samples. `replay` reinserts it as it is. A replay that starts at sample $n_0$ therefore gives the same output as a replay from the first sample with the input preceded by zeros up to $n_0$. The output is a window on that result, so that the drift cuts off neither end of the signal. The window starts where the receiver that leads arrives, among all the receivers in the file, a whole number of samples of `fs_delay` before or after $n_0$. Its first sample falls on the sampling grid of the input, and it is padded by the largest delay the drift reaches within it. All receivers are moved by the same number of samples, so the delays and phases between receivers are those of the recording.

### `theta_hat` (phase tracking only)

* **Type**: Numeric matrix, size `[receiver, time]`
* **Units**: Radians
* **Sampling rate**: `params.fs_delay`
* **Description**: The phase estimate $\hat\theta(nT_s)$, a time-varying phase correction. In this mode, `h_hat` contains the *drifting* impulse response $\hat{h}(\tau, t)$ (delay drift is embedded in the taps). Only the phase is tracked separately. The baseband received signal is modeled as:

  $$v(t) = \sum_n d(n)\, h(t - nT, t)\, e^{j\theta(t)} + w(t)$$

  where $d(n)$ are the transmitted data symbols, $h(\tau, t)$ is the time-varying impulse response at delay $\tau$ and time $t$ with drifting taps, $T$ is the symbol interval, $\theta(t)$ is the channel phase, and $w(t)$ is the additive complex baseband noise.

### Duration constraint

The phase field (`theta_hat` or `phi_hat`) must cover the same duration as `h_hat`. For `theta_hat`, this requires:

```
size(theta_hat, 2) / params.fs_delay == size(h_hat, 3) / params.fs_time
```

The last impulse-response snapshot is held through the end of its time interval. The whole convolution must fit within the recording, also when the start is chosen at random.

## Optional fields

### `f_resamp`

* **Type**: Scalar, or vector of size `[receiver, 1]` or `[1, receiver]` (double precision)
* **Units**: Unitless resampling factor
* **Description**: A constant resampling factor, typically the inverse of the factor used to remove the nominal Doppler frequency offset before channel estimation.

A scalar applies to every receiver. A vector supplies one factor per receiver, ordered as in `h_hat`. The `array_index` argument selects the corresponding factors, just as it selects receivers in `phi_hat`.

What the file holds at the instant $s$, counted from the start of the recording, arrives at $f_{\text{resamp}}\, s$, or at $f_{\text{resamp}}\,(s - \hat\varphi(s)/(2\pi f_c))$ with `phi_hat`. The factor is therefore the phase ramp $2\pi f_c\,(1 - f_{\text{resamp}})\,s$ added to `phi_hat`, and it scales the drift that `phi_hat` carries. `replay` reinserts this ramp in the same step as `phi_hat`, with the same window on the output. It uses the factor exactly, not as a ratio of integers, and all output columns have the same length. With `theta_hat` and no `phi_hat`, the ramp is the whole delay drift, and `theta_hat` changes only the phase. For reconstruction, `unpack` reinserts the same ramp, $(1/f_{\text{resamp}} - 1)\,2\pi f_c t$ on the clock of the receiver, as phase rotation and delay drift. Its snapshot at $t$ takes `h_hat`, `phi_hat`, and `theta_hat` at that $s$.

### `meta`

The `meta` structure is optional but strongly encouraged. The following fields are written by the [estimate](https://github.com/uwa-channels/estimate) scripts; `replay`, `noisegen`, and `unpack` do not read `meta`:

| Field | Type | Description |
|-------|------|-------------|
| `description` | string | Free-text description of the experiment. |
| `nsd` | scalar | Samples per symbol $N_s$ in the delay domain. It sets the normalization of `h_hat` (see [`h_hat`](#h_hat)); `2` when absent. |
| `nst` | scalar | Samples per symbol in the time domain. |
| `K_1` | scalar | Anti-causal filter length [symbols]. |
| `K_2` | scalar | Causal filter length [symbols]. |
| `fc` | scalar | Center frequency $f_c$ [Hz]. |
| `element_spacing` | scalar | Array element spacing $\ell$ [m]. |
| `vertical` | logical | `true` if vertical array. |
| `delay_tracking` | logical | `true` if delay tracking is enabled (`phi_hat` present). |
| `limit` | scalar | Lower dB limit for plotting. |
| `optim` | scalar | Optimizer used: `1` LMS, `2` RLS, `3` SFTF. |
| `mu` | scalar | LMS step size $\mu$ (when `optim == 1`). |
| `lambda` | scalar | Forgetting factor $\lambda$ (when `optim == 2` or `3`). |
| `regularization` | scalar | Regularization factor (when `optim == 2` or `3`). |
| `Kf_1` | scalar | PLL loop filter coefficient $K_{f_1}$. |
| `Kf_2` | scalar | PLL loop filter coefficient $K_{f_2}$. |
| `nslr` | scalar | Delay tracking rate (when `delay_tracking == true`). |
| `codename` | string | Short identifier for the channel (e.g., `"blue_1"`). |

You can add fields to `meta` for other experiment details.

## Noise file format

Each noise `.mat` file contains the following fields:

| Field | Type | Description |
|-------|------|-------------|
| `Fs` | scalar | Sampling rate $f_s$ at which noise statistics were measured [Hz]. |
| `R` | scalar | Bandwidth $B$ of the recorded noise [Hz]. Despite the field name, this is not the symbol rate $R$ used on the channel pages. |
| `alpha` | scalar | Characteristic exponent $\alpha$ of the symmetric $\alpha$-stable distribution: `2` Gaussian, `< 2` impulsive. |
| `beta` | tensor `[M, M, L+1]` | Mixing coefficients $\beta_{ij}(kT_s)$ for spatiotemporal noise coloring, where $M$ is the number of array elements and $L$ is the maximum lag (both defined below). |
| `fc` | scalar | Center frequency $f_c$ [Hz]. |
| `version` | scalar | Noise struct version number. `noisegen` rejects files with a version below `1.0`. |

`noisegen` reads `Fs`, `alpha`, `beta`, and `version`. It generates noise at `Fs`, then resamples it to the requested rate.

The coefficients in `beta` are normalized across the full array: the expected noise powers of all $M$ elements sum to $M$, and each element keeps its measured power relative to the others. When `array_index` selects a subset, the sum of the selected elements' noise powers need not equal the number selected. When $\alpha < 2$ the variance is undefined, and the pseudo-power $2c^2$, with $c$ the scale parameter, takes its place. With the innovations defined below, the expected (pseudo-)power of element $i$ is

$$P_i = \left(\sum_{j=0}^{M-1}\sum_{k=0}^{L}\left|\beta_{ij}(kT_s)\right|^{\alpha}\right)^{2/\alpha}, \qquad \sum_{i=0}^{M-1} P_i = M$$

For $\alpha = 2$, $P_i$ is the sum of the squared coefficients. `noisegen` does not rescale the mixed noise, so with all $M$ elements selected its average power per element is $1$, before any resampling.

`noisegen` uses the mixing equation:

$$\hat{n}_i(nT_s) = \sum_{j=0}^{M-1}\sum_{k=0}^{L}\beta_{ij}(kT_s)\,\eta_j(nT_s + kT_s)$$

Here $\hat{n}_i$ is the synthetically generated noise on hydrophone $i$, with the hydrophone indices running as $i, j = 0, \ldots, M-1$. The sampling interval is $T_s = 1/f_s$, where `Fs` stores $f_s$. The maximum discrete lag with non-negligible covariance is $L$, so $\beta_{ij}(kT_s)$ has $L+1$ taps, $k = 0, \ldots, L$.

The innovations $\eta_j(nT_s) \sim \mathcal{S}_\alpha(0, 1/\sqrt{2})$ are i.i.d. symmetric $\alpha$-stable variates with zero location and scale $1/\sqrt{2}$; this scale ensures that the distribution reduces to the standard Gaussian $\mathcal{N}(0, 1)$ when $\alpha = 2$.

The sum runs forward in time, $\eta_j(nT_s + kT_s)$, which is the convention under which `beta` is estimated by [NoiseModels.jl](https://github.com/org-arl/NoiseModels.jl). For an array, mixing backward instead, $\eta_j(nT_s - kT_s)$, reverses the time direction of the correlation between elements while leaving the zero-lag covariance unchanged.
