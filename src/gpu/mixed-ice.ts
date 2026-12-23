import { CP, EPS, LV, RV } from '../core/constants'
import { CRYSTAL_MASS, DROPLET_MASS, LF, LS, MAX_CRYSTAL_MASS, T_HOMOGENEOUS } from '../core/ice'
import { ICE_WATER_TOLERANCE } from '../core/ice2m-batch'

// Smallest Float32 theta for which the CPU selects liquid saturation.
export function mixedThreshold(exner: number) {
  const theta = new Float32Array([T_HOMOGENEOUS / exner])
  if (theta[0] * exner < T_HOMOGENEOUS) new Uint32Array(theta.buffer)[0]++
  return theta[0]
}

export const mixedIceWGSL = /* wgsl */`
fn mixedIce(input: SecondaryCell, env: vec4f, limits: vec4f, dt: f32, threshold: f32) -> SecondaryCell {
  let intermediate = secondaryIce(input, env, limits, dt);
  var f = intermediate.state;
  let preIce = intermediate.iceBefore;
  let preGraupel = intermediate.cloudBefore;
  var retained = input.state.iceNumber;
  if (input.iceBefore > 0.0) { retained *= preIce / input.iceBefore; }
  let gain = f.ice - preIce;
  let lost = preGraupel - f.graupel;
  let tol = ${ICE_WATER_TOLERANCE};
  if (lost < 0.0 || gain < 0.0 || f.iceNumber < retained * (1.0 - tol)
      || lost > gain + tol * (preGraupel + f.ice)
      || abs(f.iceNumber - retained - gain / ${CRYSTAL_MASS}) > tol * (retained + f.ice / ${CRYSTAL_MASS})) {
    f.wet = -1.0;
    return SecondaryCell(f, 0.0, preGraupel);
  }

  // Like saturationAdjustMixed, choose the phase once, before latent heating.
  let liquid = f.theta >= threshold;
  let heat = ${LF} / (${CP}.0 * env.x);
  let tc0 = (f.theta - env.w) * env.x + limits.x;
  if (liquid) {
    if (f.ice > 0.0 && tc0 > 0.0) {
      let melt = min(f.ice, tc0 * ${CP}.0 / ${LF}.0);
      f.iceNumber *= 1.0 - melt / f.ice;
      f.ice -= melt;
      f.cloud += melt;
      f.theta -= heat * melt;
    }
  } else if (f.cloud > 0.0) {
    f.iceNumber += f.cloud / ${DROPLET_MASS};
    f.ice += f.cloud;
    f.theta += heat * f.cloud;
    f.cloud = 0.0;
  }
  let latent = select(${LS}.0, ${LV}.0, liquid);
  var total = 0.0;
  for (var k = 0; k < 2; k++) {
    let tk = f.theta * env.x;
    let tc = (f.theta - env.w) * env.x + limits.x;
    var es: f32;
    if (liquid || tc >= 0.0) {
      es = 611.2 * exp(17.67 * tc / (tc + 243.5));
    } else {
      es = 611.21 * exp(22.587 * tc / (tc + 273.86));
    }
    let qs = clamp(${EPS} * es / max(1000.0, env.y - es), 0.0, 0.045);
    let d = max(-select(f.ice, f.cloud, liquid),
      (f.q - qs) / (1.0 + latent * latent * qs / (${CP * RV}.0 * tk * tk)));
    if (d == 0.0) { break; }
    f.q -= d;
    if (liquid) { f.cloud += d; } else { f.ice += d; }
    f.theta += latent / (${CP}.0 * env.x) * d;
    total += d;
  }
  f.iceNumber = select(0.0, clamp(f.iceNumber, f.ice / ${MAX_CRYSTAL_MASS}, f.ice / ${CRYSTAL_MASS}), f.ice > 1e-12);
  return SecondaryCell(f, max(0.0, -total), preGraupel);
}
`
