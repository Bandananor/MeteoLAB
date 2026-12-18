// Isolated G4 kernel. Inputs are the 2M rain + 2M ice state just before ice2mProcesses.
// Charge, secondary ice, saturation adjustment and the cold-pool tracer remain with the caller.
import { CP, EPS, RV } from '../core/constants'
import { LF, LS, N0S, RHO_S, T0 } from '../core/ice'
import {
  BIGG_A, BIGG_B, GRAUPEL_2M, GRAUPEL_SWEEP, HAIL_2M, HAIL_SWEEP, HAIL_TIME, ICE2M_MIN, meanVolumeOf,
  SNOW_GRAUPEL, SNOW_GRAUPEL_DENSITY,
} from '../core/ice2m'
import { CLOUD_DROPLETS, RAIN_MIN, RHO_00, RHO_W, XV_MAX } from '../core/rain2m'
import { iceGammaWGSL, iceLawKnots } from './ice2m'
import { rainFallWGSL, rainNumberWGSL } from './rain2m'

const sweep = (key: keyof typeof GRAUPEL_SWEEP) => {
  const triple = ({ a, b, c }: typeof GRAUPEL_SWEEP[typeof key]) => `vec3f(${a}, ${b}, ${c})`
  return `select(${triple(HAIL_SWEEP[key])}, ${triple(GRAUPEL_SWEEP[key])}, graupel)`
}

/** Two vec4s per level. The CPU multiplies a Float32 theta by an unrounded Exner function.
 * Compare theta itself with the largest float whose CPU temperature is at or below each limit.
 * Near freezing also keep the signed residual at the nearest representable theta, for the rates. */
export function iceLevel(exner: number, p: number, rho: number) {
  const level = new Float32Array([exner, p, rho, T0 / exner, 0, 0, 0, 0])
  level[4] = level[3] * exner - T0
  const bits = new Uint32Array(level.buffer)
  for (const [i, limit] of [243.15, 242, 271.15].entries()) {
    level[i + 5] = limit / exner
    if (level[i + 5] * exner > limit) bits[i + 5]--
  }
  return level
}

export const iceProcessesWGSL = /* wgsl */`
${rainNumberWGSL}${rainFallWGSL}${iceGammaWGSL}
// 16 scalar slots per cell. The last two hold cooling in K and a wet-growth bit mask (1 graupel, 2 hail).
struct IceCell {
  theta: f32, q: f32, cloud: f32, ice: f32, iceNumber: f32, snow: f32, rain: f32, rainNumber: f32,
  graupel: f32, graupelNumber: f32, graupelVolume: f32, hail: f32, hailNumber: f32, hailVolume: f32,
  cooling: f32, wet: f32,
}

struct Air {
  tk: f32, tc: f32, lv: f32, dv: f32, ka: f32, nu: f32, lf: f32, cw: f32, ci: f32, vent: f32, qss0: f32,
}

fn iceAir(tk: f32, tc: f32, p: f32, rho: f32) -> Air {
  let lv = 2500837.367 * pow(${T0} / tk, 0.167 + 3.67e-4 * tk);
  let dv = 2.11e-5 * pow(tk / ${T0}, 1.94) * (101325.0 / p);
  let mu = 1.832e-5 * (416.16 / (tk + 120.0)) * pow(tk / 296.0, 1.5);
  let nu = mu / rho;
  let lf = 333690.6098 + 2030.61425 * tc - 10.46708312 * tc * tc;
  let cw = select(4187.0, 4203.1548 + 0.0130572 * (tc - 35.0) * (tc - 35.0), tc < 0.0);
  return Air(tk, tc, lv, dv, 2.43e-2 * mu / 1.718e-5, nu, lf, cw, (2.118636 + 0.007371 * tc) * 1e3,
    pow(nu / dv, 1.0 / 3.0) / sqrt(nu), 380.0 / p);
}

// q, number and volume per kg of air travel together in a vec3.
fn rimerDensity(x: vec3f, graupel: bool) -> f32 {
  if (!(x.z > 0.0 && x.x > 0.0)) { return select(${HAIL_2M.rhoNone}.0, ${GRAUPEL_2M.rhoNone}.0, graupel); }
  return clamp(x.x / x.z, select(${HAIL_2M.rhoMin}.0, ${GRAUPEL_2M.rhoMin}.0, graupel), 900.0);
}

fn iceVolume(q: f32, n: f32, density: f32, graupel: bool) -> f32 {
  let lo = ${meanVolumeOf(GRAUPEL_2M, 0, 1, 1)};
  let hi = select(${meanVolumeOf(HAIL_2M, 1, 1, 1)}, ${meanVolumeOf(GRAUPEL_2M, 1, 1, 1)}, graupel);
  return clamp(q / (density * max(n, 1e-30)), lo, hi);
}

fn iceNumber(x: vec3f, graupel: bool) -> f32 {
  let density = rimerDensity(x, graupel);
  let n = select(x.x / (density * ${Math.PI / 6 * 1e-9}), x.y, x.y > 0.0);
  return x.x / (density * iceVolume(x.x, n, density, graupel));
}

fn boundRimer(x: vec3f, graupel: bool) -> vec3f {
  if (!(x.x > ${ICE2M_MIN})) { return vec3f(max(x.x, 0.0), 0.0, 0.0); }
  let v = vec3f(x.xy, x.x / rimerDensity(x, graupel));
  return vec3f(v.x, iceNumber(v, graupel), v.z);
}

struct Rimer {
  q: f32, n: f32, v: f32, density: f32, xv: f32, dv: f32, dn: f32, vm: f32,
  alpha: f32, a: f32, b: f32, vent: f32,
}

fn rimer(x: vec3f, graupel: bool, rho: f32, fvent: f32) -> Rimer {
  let alpha = select(1.0, 0.0, graupel);
  let density = rimerDensity(x, graupel);
  let n = iceNumber(x, graupel);
  let xv = iceVolume(x.x, n, density, graupel);
  let dv = pow(${6 / Math.PI} * xv, 1.0 / 3.0);
  let dn = dv / select(${Math.cbrt(24)}, ${Math.cbrt(6)}, graupel);
  let laws = array<vec2f, 9>(${iceLawKnots.join(', ')});
  let pos = max(0.0, (density - 50.0) / 100.0);
  let k = min(7u, u32(pos));
  let law = laws[k] + (pos - f32(k)) * (laws[k + 1u] - laws[k]);
  let a = law.x;
  let b = law.y;
  let speed = sqrt(${RHO_00} / max(0.05, rho)) * a;
  let vm = min(70.0, speed * pow(dn, b) * gammaOnePlus(b) * (1.0 + alpha*b) * nextThree(1.0 + alpha, b));
  // Gamma(2.5 + alpha + b/2) / Gamma(1 + alpha), alpha = 0 or 1.
  let half = 0.5 + 0.5*b;
  let ventilation = 0.78 * (1.0 + alpha) + 0.308 * fvent * pow(dn, half) * sqrt(speed)
    * gammaOnePlus(half) * (1.0 + half) * select(2.0 + half, 1.0, graupel);
  return Rimer(x.x, n, select(x.x / density, x.z, x.z > 0.0), density, xv, dv, dn, vm, alpha, a, b, ventilation);
}

fn wetOnset(r: Rimer, t: Air, rho: f32, qv: f32, ql: f32, swept: f32) -> f32 {
  let h1 = -t.ka * t.tc - t.lv * t.dv * rho * (qv - t.qss0);
  if (!(h1 > 0.0 && ql > 0.0)) { return 0.0; }
  var d = 0.005;
  for (var i = 0; i < 10; i++) {
    let vth = sqrt(${RHO_00} / rho) * r.a * pow(d, r.b);
    let x2 = pow(t.nu / t.dv, 1.0 / 3.0) * sqrt(vth * d / t.nu);
    let ah = select(1.0 + 0.108*x2*x2, 0.78 + 0.308*x2, x2 > 1.4);
    let den = vth * rho * ((t.lf + t.cw * t.tc) * ql + t.ci * t.tc * swept);
    if (!(den > 0.0)) { return 0.0; }
    d = max(0.005, 8.0 * ah * h1 / den);
  }
  return d;
}

fn shedVolume(r: Rimer, melt: bool) -> f32 {
  let big = (3.0 + r.alpha) * r.dn;
  let three = ${Math.PI / 6 * .003 ** 3};
  if (melt) {
    let own = min(${RHO_W * XV_MAX * 64 / 6}, r.density * r.xv) / ${RHO_W}.0;
    let w = clamp((r.dv - 0.008) / 0.012, 0.0, 1.0);
    return 1.0 / ((1.0 - w) / own + w / three);
  }
  if (big > 0.02) { return ${Math.PI / 6 * .0015 ** 3 / 4.5}; }
  if (big > 0.008) { return three / 4.5; }
  return min(${XV_MAX * 64 / 6}, ${Math.PI / 6 / RHO_W} * r.density * big * big * big) / 4.5;
}

fn rimeDensity(d: f32, v: f32, tc: f32, graupel: bool) -> f32 {
  if (d == 0.0) { return select(500.0, 170.0, graupel); }
  return clamp(300.0 * pow(-3e5 * d * v / tc, 0.44), select(500.0, 170.0, graupel), 900.0);
}

fn sweepFactor(c: vec3f, dx: f32, dy: f32) -> f32 {
  return c.x * dx * dx + c.y * dx * dy + c.z * dy * dy;
}

fn ice2mProcesses(cell: IceCell, env: vec4f, limits: vec4f, dt: f32) -> IceCell {
  let exner = env.x;
  let p = env.y;
  let rho = env.z;
  var f = cell;
  f.cooling = 0.0;
  f.wet = 0.0;
  // All temperature-dependent rates use the temperature at entry, even after freezing.
  let tc = (cell.theta - env.w) * exner + limits.x;
  let t = iceAir(cell.theta * exner, tc, p, rho);
  let heat = 1.0 / (${CP}.0 * exner);
  if (t.tc < 0.0) {
    if (f.rain > ${RAIN_MIN} && f.rainNumber > 0.0) {
      let xv = rainVolume(f.rain, f.rainNumber);
      let k = ${BIGG_B}.0 * (exp(-${BIGG_A} * t.tc) - 1.0);
      let qf = min(f.rain, f.rain * k * 20.0 * xv * dt);
      let nf = min(f.rainNumber, f.rainNumber * k * xv * dt);
      if (qf > 0.0) {
        f.rain -= qf;
        f.rainNumber -= nf;
        f.graupel += qf;
        f.graupelNumber += nf;
        f.graupelVolume += qf / 900.0;
        f.theta += ${LF}.0 * heat * qf;
      }
    }
    if (f.snow > ${SNOW_GRAUPEL}) {
      let m = min(f.snow, 1e-3 * exp(0.09 * t.tc) * (f.snow - ${SNOW_GRAUPEL}) * dt);
      let lambda = sqrt(sqrt(${Math.PI * RHO_S * N0S} / (rho * f.snow)));
      let mean = rho * f.snow * lambda / ${N0S}.0;
      f.snow -= m;
      f.graupel += m;
      f.graupelNumber += m / mean;
      f.graupelVolume += m / ${SNOW_GRAUPEL_DENSITY}.0;
    }
  }

  let nc = ${CLOUD_DROPLETS}.0 * rho / ${RHO_00};
  var dc = 0.0;
  if (f.cloud > 1e-9) { dc = pow(6.0 * rho * f.cloud / (${Math.PI * RHO_W} * nc), 1.0 / 3.0); }
  let rc = 0.5 * dc;
  let ehw = select(0.0, clamp(-0.27544 + rc * (0.26249e6 + rc * (-1.8896e10 + rc * 4.4626e14)), 0.0, 0.9), dc >= 2.4e-6);
  var meltLeft = max(0.0, ${CP}.0 * t.tc / ${LF}.0);
  var toHail = vec3f(0.0);
  var g = vec3f(f.graupel, f.graupelNumber, f.graupelVolume);
  var h = vec3f(f.hail, f.hailNumber, f.hailVolume);

  // Hail sees the water left after graupel. Transfer the wet graupel tail only after both passes.
  for (var kind = 0; kind < 2; kind++) {
    let graupel = kind == 0;
    let x = select(h, g, graupel);
    if (!(x.x > ${ICE2M_MIN})) {
      let emptyClass = vec3f(max(0.0, x.x), 0.0, 0.0);
      if (graupel) { g = emptyClass; } else { h = emptyClass; }
      continue;
    }
    let r = rimer(x, graupel, rho, t.vent);
    let nm3 = rho * r.n;
    let dropletMass = ${sweep('dropletMass')};
    let expMass = ${sweep('exponentialMass')};
    let expNumber = ${sweep('exponentialNumber')};
    var qacw = 0.0;
    var qacr = 0.0;
    var cacr = 0.0;
    var qaci = 0.0;
    var qacs = 0.0;
    var dr = 1e-3;
    if (f.cloud > 1e-9 && ehw > 0.0) {
      qacw = min(0.5 * f.cloud / dt, ${Math.PI / 4} * ehw * nm3 * f.cloud * r.vm * sweepFactor(dropletMass, r.dv, dc));
    }
    if (f.rain > ${RAIN_MIN} && f.rainNumber > 0.0) {
      dr = pow(${6 / Math.PI} * rainVolume(f.rain, f.rainNumber), 1.0 / 3.0);
      let vr = rainFallSpeeds(f.rain, f.rainNumber, rho).x;
      let vt = sqrt((r.vm - vr) * (r.vm - vr) + 0.04 * r.vm * vr);
      let er = select(1.0, min(1.0, exp(-40e-6 / dr) * exp(-40e-6 / r.dv)), graupel);
      qacr = min(0.1 * f.rain / dt, ${Math.PI / 4} * er * nm3 * f.rain * vt * sweepFactor(expMass, r.dv, dr));
      cacr = min(0.1 * f.rainNumber / dt, ${Math.PI / 4} * er * nm3 * f.rainNumber * vt * sweepFactor(expNumber, r.dv, dr));
    }

    var dq = 0.0;
    var dn = 0.0;
    var dvol = 0.0;
    var toRain = 0.0;
    var toRainN = 0.0;
    if (t.tc < 0.0) {
      if (f.ice > 1e-12 && f.iceNumber > 0.0) {
        let di = pow(6.0 * f.ice / (${Math.PI * 900} * f.iceNumber), 1.0 / 3.0);
        let e = select(0.2, min(1.0, 0.1 * exp(0.1 * t.tc)), graupel);
        qaci = min(0.1 * f.ice / dt, e * ${Math.PI / 4} * nm3 * f.ice * r.vm * sweepFactor(dropletMass, r.dv, di));
      }
      if (f.snow > 1e-12) {
        let ns = ${N0S}.0 / sqrt(sqrt(${Math.PI * RHO_S * N0S} / (rho * f.snow)));
        let ds = pow(6.0 * rho * f.snow / (${Math.PI * RHO_S} * ns), 1.0 / 3.0);
        let e = 0.5 * exp(0.09 * t.tc) * select(1.0, clamp((r.density - 300.0) / 300.0, 0.0, 1.0), graupel);
        qacs = min(0.1 * f.snow / dt, e * ${Math.PI / 4} * nm3 * f.snow * r.vm * sweepFactor(expMass, r.dv, ds));
      }
      let dry = qacw + qacr + qaci + qacs;
      var wet = dry;
      if (cell.theta > limits.y) {
        let den = t.lf + t.cw * t.tc;
        let fwet1 = ${2 * Math.PI} * (t.lv * t.dv * rho * (t.qss0 - f.q) - t.ka * t.tc) / (rho * den);
        let fwet2 = 1.0 - t.ci * t.tc / den;
        wet = max(0.0, r.dn * r.vent * nm3 * fwet1 + fwet2 * (qaci + qacs));
      }
      let shed = min(0.0, wet - dry);
      dq += (dry + shed) * dt;
      toRainN -= cacr * dt;
      if (shed < 0.0) {
        f.wet += select(2.0, 1.0, graupel);
        let volume = wet / 900.0 * dt;
        dvol += volume - min((1.0 - r.density / 900.0) * r.v, volume);
        toRain -= shed * dt;
        toRainN -= shed * dt / (${RHO_W}.0 * shedVolume(r, false));
      } else {
        let rhoCloud = rimeDensity(dc, r.vm, t.tc, graupel);
        let rhoRain = rimeDensity(dr, r.vm, t.tc, graupel);
        dvol += (qacw / rhoCloud + qacr / rhoRain + (qaci + qacs) / max(rhoCloud, 170.0)) * dt;
      }
      f.cloud -= qacw * dt;
      f.rain -= qacr * dt;
      f.ice -= qaci * dt;
      f.snow -= qacs * dt;
      f.theta += ${LF}.0 * heat * max(0.0, (qacw + qacr) * dt + shed * dt);
      if (graupel && cell.theta > limits.z && cell.theta <= limits.w && r.q > 1e-4 && qacw * dt > 1e-12) {
        let d0 = wetOnset(r, t, rho, f.q, ehw * f.cloud + f.rain, min(1.0, 0.1 * exp(0.1 * t.tc)) * f.ice);
        if (d0 > 0.0 && d0 < 0.15) {
          let ratio = min(100.0, d0 / r.dn);
          let tail = 1.0 + ratio * (1.0 + ratio * (0.5 + ratio / 6.0));
          let share = min(0.1, exp(-ratio) * tail * dt / ${HAIL_TIME}.0);
          let m = share * r.q;
          if (m > 0.0) {
            let nn = min(r.n, share / tail * r.n);
            dq -= m;
            dn -= nn;
            dvol -= m / r.density;
            toHail = vec3f(m, nn, m / r.density);
          }
        }
      }

      let es = 611.21 * exp(22.587 * t.tc / (t.tc + 273.86));
      let qsi = clamp(${EPS} * es / max(1000.0, p - es), 0.0, 0.045);
      let ls = t.lv + t.lf;
      let fai = ls * ls / (t.ka * ${RV} * t.tk * t.tk);
      let fbi = 1.0 / (rho * t.dv * qsi);
      let rate = ${4 * Math.PI} / rho * (f.q / qsi - 1.0) / (fai + fbi) * nm3 * r.vent * 0.5 * r.dn;
      let saturation = 1.0 + ${LS * LS} * qsi / (${CP * RV} * t.tk * t.tk);
      if (rate > 0.0) {
        let m = min(rate * dt, max(0.0, (f.q - qsi) / saturation));
        dq += m;
        dvol += m / r.density;
        f.q -= m;
        f.theta += ${LS}.0 * heat * m;
      } else if (rate < 0.0) {
        let m = min(min(-rate * dt, 0.1 * r.q), (qsi - f.q) / saturation);
        if (m > 0.0) {
          dq -= m;
          dn -= r.n * m / r.q;
          dvol -= m / r.density;
          f.q += m;
          f.theta -= ${LS}.0 * heat * m;
          f.cooling += ${LS}.0 * heat * m;
        }
      }
    } else {
      f.cloud -= qacw * dt;
      toRain += qacw * dt;
      toRainN += qacw * dt / (${RHO_W}.0 * shedVolume(r, false));
      let fmlt1 = ${2 * Math.PI} * (t.lv * t.dv * (t.qss0 - f.q) - t.ka * t.tc / rho) / t.lf;
      let fmlt2 = -t.cw * t.tc / t.lf;
      let rate = min(0.0, fmlt1 * nm3 * r.vent * r.dn + fmlt2 * (qacr + qacw));
      let m = min(min(r.q, -rate * dt), meltLeft);
      if (m > 0.0) {
        meltLeft -= m;
        dq -= m;
        dn -= min(0.95 * r.n, r.n * m / r.q);
        dvol -= m / r.density + min((1.0 - r.density / 900.0) * r.v, m / 900.0);
        toRain += m;
        toRainN += m / (${RHO_W}.0 * shedVolume(r, true));
        f.theta -= ${LF}.0 * heat * m;
        f.cooling += ${LF}.0 * heat * m;
      }
    }
    let updated = max(vec3f(0.0), vec3f(r.q + dq, r.n + dn, r.v + dvol));
    if (graupel) { g = updated; } else { h = updated; }
    f.rain += toRain;
    f.rainNumber = max(0.0, f.rainNumber + toRainN);
  }
  g = boundRimer(g, true);
  h = boundRimer(h + toHail, false);
  f.graupel = g.x;
  f.graupelNumber = g.y;
  f.graupelVolume = g.z;
  f.hail = h.x;
  f.hailNumber = h.y;
  f.hailVolume = h.z;
  f.ice = max(f.ice, 0.0);
  f.snow = max(f.snow, 0.0);
  f.cloud = max(f.cloud, 0.0);
  f.rainNumber = boundedRainNumber(f.rain, f.rainNumber, rho);
  return f;
}
`
