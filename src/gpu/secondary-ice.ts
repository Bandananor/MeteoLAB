import { N0R, RHO_W } from '../core/graupel'
import { CRYSTAL_MASS, fragmentsPerKg, SPLINTERS } from '../core/ice'

// Two extra slots carry pre-snow inputs on upload and pre-splinter masses on readback.
export const secondaryIceWGSL = /* wgsl */`
struct SecondaryCell { state: IceCell, iceBefore: f32, cloudBefore: f32 }

fn secondaryIce(input: SecondaryCell, env: vec4f, limits: vec4f, dt: f32) -> SecondaryCell {
  var f = ice2mProcesses(input.state, env, limits, dt);
  let preIce = f.ice;
  let preGraupel = f.graupel;
  if (input.iceBefore > 0.0) {
    f.iceNumber *= f.ice / input.iceBefore;
  }
  // Re-evaluate temperature AFTER latent heating, using the level's freezing residual.
  let tc = (f.theta - env.w) * env.x + limits.x;
  let efficiency = max(0.0, min((-3.0 - tc) / 2.0, (tc + 8.0) / 3.0));
  var count = efficiency * ${SPLINTERS}.0 * max(0.0, input.cloudBefore - f.cloud);
  let frozen = input.state.rain - f.rain;
  if (tc < 0.0 && frozen > 0.0) {
    let lambda = sqrt(sqrt(${Math.PI * RHO_W * N0R} / (env.z * input.state.rain)));
    count += (${fragmentsPerKg(1)} / lambda) * frozen;
  }
  if (count > 0.0) {
    let demand = count * ${CRYSTAL_MASS};
    let fromG = min(f.graupel, demand);
    let fromS = min(f.snow, demand - fromG);
    f.graupel -= fromG;
    f.snow -= fromS;
    f.ice += fromG + fromS;
    f.iceNumber += (fromG + fromS) / ${CRYSTAL_MASS};
  }
  return SecondaryCell(f, preIce, preGraupel);
}
`
