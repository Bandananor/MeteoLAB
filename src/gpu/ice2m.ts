import { fallLaw, ICE2M_MIN } from '../core/ice2m'
import { RHO_00 } from '../core/rain2m'

// Keep the knots of the CPU law, including its linear extrapolation above 850 kg/m³.
export const iceLawKnots = Array.from({ length: 9 }, (_, i) => `vec2f(${fallLaw(50 + i * 100).join(', ')})`)

export const iceGammaWGSL = /* wgsl */`
// Lanczos for Gamma(1+b), followed by the recurrence for the higher moments.
fn gammaOnePlus(b: f32) -> f32 {
  let t = b + 7.5;
  let a = 1.0 + 676.52036812 / (b + 1.0) - 1259.13921672 / (b + 2.0)
    + 771.32342878 / (b + 3.0) - 176.61502916 / (b + 4.0)
    + 12.50734328 / (b + 5.0) - 0.138571095 / (b + 6.0)
    + 9.98437e-6 / (b + 7.0) + 1.50563e-7 / (b + 8.0);
  return ${Math.sqrt(2 * Math.PI)} * pow(t, b + 0.5) * exp(-t) * a;
}

fn nextThree(k: f32, b: f32) -> f32 {
  let x = k + b;
  return x * (x + 1.0) * (x + 2.0) / (k * (k + 1.0) * (k + 2.0));
}

`
export const iceSpeedsWGSL = /* wgsl */`${iceGammaWGSL}fn iceSpeeds(q: f32, n: f32, vol: f32, rho: f32) -> vec3f {
  if (!(q > ${ICE2M_MIN}) || !(n > 0.0)) { return vec3f(0.0); }
  let density = particleDensity(q, vol);
  let laws = array<vec2f, 9>(${iceLawKnots.join(', ')});
  let pos = max(0.0, (density - 50.0) / 100.0);
  let i = min(7u, u32(pos));
  let law = laws[i] + (pos - f32(i)) * (laws[i + 1u] - laws[i]);
  let b = law.y;
  let k = 1.0 + m.alpha;
  let shape = k * (k + 1.0) * (k + 2.0);
  let xv = clamp(q / (density * max(n, 1e-30)), m.lo, m.hi);
  let dn = pow(${6 / Math.PI} * xv / shape, 1.0 / 3.0);
  let base = sqrt(${RHO_00} / max(0.05, rho)) * law.x * pow(dn, b);
  // Graupel alpha = 0, hail alpha = 1.
  let number = base * gammaOnePlus(b) * (1.0 + m.alpha * b);
  let mass = number * nextThree(k, b);
  return min(vec3f(70.0), vec3f(mass, number, mass * nextThree(k + 3.0, b)));
}

`
