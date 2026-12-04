import { CP, EPS, LV } from '../core/constants'
import { CLOUD_DROPLETS, G1, NUMBER_MIN, RAIN_BREAK_FACTOR, RAIN_MIN, RHO_00, RHO_W, XV_MAX, XV_MIN } from '../core/rain2m'

// WGSL counterpart of boundedNumber. Keep q unchanged, including when seeding from 1M.
export const rainNumberWGSL = `
fn rainVolume(q: f32, n: f32) -> f32 {
  return clamp(q / (${RHO_W}.0 * n), ${XV_MIN}, ${XV_MAX});
}

fn boundedRainNumber(q: f32, number: f32, rho: f32) -> f32 {
  if (!(q > ${RAIN_MIN})) { return 0.0; }
  var n = number;
  if (!(n > ${NUMBER_MIN})) {
    let lambda = sqrt(sqrt(${Math.PI * RHO_W * 8e6} / (rho * q)));
    n = 8e6 / lambda / rho;
  }
  let volume = rainVolume(q, n);
  return q / (${RHO_W}.0 * volume);
}`

export const rainFallWGSL = `
// Mass, number and reflectivity. Use the incoming number, before any reseeding.
fn rainFallSpeeds(q: f32, n: f32, rho: f32) -> vec3f {
  if (!(q > ${RAIN_MIN}) || !(n > ${NUMBER_MIN})) { return vec3f(0.0); }
  let dn = pow(rainVolume(q, n) / ${Math.PI}, 1.0 / 3.0);
  let a = 516.575 * dn;
  let inv = 1.0 / (1.0 + a);
  let inv2 = inv * inv;
  let inv4 = inv2 * inv2;
  let scale = 10.0 * sqrt(${RHO_00} / max(0.05, rho));
  return scale * vec3f(1.0 - inv4, a * inv, 1.0 - inv4 * inv2 * inv);
}`

export const rainProcessesWGSL = `
struct RainResult { water: vec4f, evaporation: f32 }

// Water = vapour, cloud, rain, drops/kg. Breakup: 0 off, 1 NSSL, 2 Morrison.
fn warmRain(water: vec4f, tk: f32, p: f32, rho: f32, dt: f32, breakup: u32, evaporate: bool) -> RainResult {
  let qc = water.y;
  let qr = water.z;
  var nr = boundedRainNumber(qr, water.w, rho) * rho;
  let nc = ${CLOUD_DROPLETS}.0 * rho / ${RHO_00};
  let aa1 = 9.44e15;
  let aa2 = 5.78e3;
  var autoMass = 0.0;
  var autoN = 0.0;
  var accretion = 0.0;
  var xvr = 0.0;
  if (nr > 0.0) { xvr = rho * qr / (${RHO_W}.0 * nr); }
  let dv = pow(6.0 * xvr / ${Math.PI}, 1.0 / 3.0);
  let radius = 0.5 * dv;
  if (qc > 1e-9) {
    let xvc = clamp(rho * qc / (${RHO_W}.0 * nc), ${Math.PI / 6 * 4e-6 ** 3}, ${Math.PI / 6 * 120e-6 ** 3});
    let dc = pow(6.0 * xvc / ${Math.PI}, 1.0 / 3.0);
    let rb = 0.5 * dc;
    let xl = max(0.0, 0.027 * rho * qc * (5e19 * rb * rb * rb * dc - 0.4));
    if (tk > 237.15 && rb > 7.51e-6 && xl > 0.0) {
      let tau = 3.72 / (1e6 * (rb - 7.5e-6) * rho * qc);
      autoMass = xl / (tau * rho);
      let cap = min(0.1 * nc / dt, 2.0 * aa1 * nc * nc * xvc * xvc);
      autoN = min(3.5e9 * xl / tau, 0.5 * cap);
      if (rho * qr > 1.2 * xl && nr > ${NUMBER_MIN}) { autoN = nr / (rho * qr) * autoMass * rho; }
    }
    var hump = 41e-6;
    if (rb > 3.5e-6) { hump = max(hump, 6.3e-4 / (1e6 * (rb - 3.5e-6))); }
    if (nr > 0.0 && radius > hump) {
      if (radius > 50e-6) { accretion = aa2 * nr * nc * ${RHO_W}.0 * xvc * (2.0 * xvc + xvr) / rho; }
      else { accretion = aa1 * nr * qc * (6.0 * xvc * xvc + ${G1}.0 * xvr * xvr); }
      accretion = min(accretion, 0.1 * qc / dt);
    }
    let take = (autoMass + accretion) * dt;
    if (take > qc) {
      let f = qc / take;
      autoMass *= f;
      autoN *= f;
      accretion *= f;
    }
  }
  var selfN = 0.0;
  if (nr > 0.0) {
    if (breakup == 2u) {
      let dn = pow(xvr / ${Math.PI}, 1.0 / 3.0);
      let ec = min(1.0, 2.0 - exp(2300.0 * (dn - 300e-6)));
      selfN = 5.78 * ec * nr * qr * rho;
    } else {
      var ec = 0.0;
      if (dv <= 2e-3) {
        ec = select(exp(-2500.0 * (dv - 6e-4)), 1.0, dv < 6.1e-4);
        selfN = select(ec * aa1 * (nr * xvr) * (nr * xvr) * ${G1}.0, ec * aa2 * nr * nr * xvr, radius >= 50e-6);
      }
      if (breakup == 1u) { selfN -= ${RAIN_BREAK_FACTOR}.0 * (1.0 - ec) * (rho * qr) * (rho * qr); }
    }
  }
  // The rescaled rates can round up by one ulp in f32.
  let gain = min(qc, (autoMass + accretion) * dt);
  var rain = qr + gain;
  nr = max(0.0, nr + (autoN - selfN) * dt);
  var evap = 0.0;
  let t = tk - 273.15;
  let es = 611.2 * exp(17.67 * t / (t + 243.5));
  let qs = clamp(${EPS} * es / max(1000.0, p - es), 0.0, 0.045);
  if (evaporate && rain > ${RAIN_MIN} && nr > 0.0 && water.x < qs) {
    let l = 2500837.367 * pow(273.15 / tk, 0.167 + 3.67e-4 * tk);
    let dvap = 2.11e-5 * pow(tk / 273.15, 1.94) * (101325.0 / p);
    let mu = 1.832e-5 * (416.16 / (tk + 120.0)) * pow(tk / 296.0, 1.5);
    let ka = 2.43e-2 * mu / 1.718e-5;
    let nu = mu / rho;
    let fvent = pow(nu / dvap, 1.0 / 3.0) / sqrt(nu);
    let resistance = l * l / (ka * 461.5 * tk * tk) + 1.0 / (rho * dvap * qs);
    let fvce = ${4 * Math.PI} / rho * (water.x / qs - 1.0) / resistance;
    let dn = pow(rainVolume(rain, nr / rho) / ${Math.PI}, 1.0 / 3.0);
    let vent = 0.78 + 0.308 * 1.8273551 * fvent * sqrt(841.99666 * sqrt(${RHO_00} / max(0.05, rho))) * pow(dn, 0.9);
    let loss = -fvce * nr * vent * 0.5 * dn * dt;
    let cap = (qs - water.x) / (1.0 + ${LV * LV} * qs / (${CP}.0 * 461.5 * tk * tk));
    evap = max(0.0, min(loss, min(0.1 * rain, cap)));
    nr -= nr * evap / rain;
    rain -= evap;
  }
  return RainResult(vec4f(water.x + evap, qc - gain, max(0.0, rain), boundedRainNumber(rain, nr / rho, rho)), evap);
}`
