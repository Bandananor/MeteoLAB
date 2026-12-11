import type { PPI } from '../core/iram-ppi'
import { L } from '../i18n'
import type { PaletteKind } from './palettes'

export const EXTRA_PRODUCTS = {
  PHIDP: { label: L('ΦDP — дифференциальная фаза', 'ΦDP — differential phase'), title: L('ΦDP · ДИФФЕРЕНЦИАЛЬНАЯ ФАЗА', 'ΦDP · DIFFERENTIAL PHASE'), kind: 'PHIDP' },
  W: { label: L('W — ширина доплеровского спектра', 'W — Doppler spectrum width'), title: L('W · ШИРИНА СПЕКТРА', 'W · SPECTRUM WIDTH'), kind: 'W' },
  SHEAR: { label: L('Сдвиг ветра 0–1 км (ДМРЛ-С)', '0–1 km wind shear (DMRL-C)'), title: L('СДВИГ ВЕТРА 0–1 КМ', '0–1 KM WIND SHEAR'), kind: 'SHEAR' },
  TURB: { label: L('Турбулентность Kₘ (ДМРЛ-С)', 'Turbulence Kₘ (DMRL-C)'), title: L('ТУРБУЛЕНТНОСТЬ · Kₘ', 'TURBULENCE · Kₘ'), kind: 'TURB' },
  NROT: { label: 'NROT — Normalized Rotation (WSR-88D)', title: 'NROT · NORMALIZED ROTATION', kind: 'NROT' },
} as const satisfies Record<string, { label: string; title: string; kind: PaletteKind }>

export type ExtraProduct = keyof typeof EXTRA_PRODUCTS

export function isExtraProduct(product: string): product is ExtraProduct {
  return Object.hasOwn(EXTRA_PRODUCTS, product)
}

export const EXTRA_HELP: Record<ExtraProduct, string> = {
  W: L('Ширина доплеровского спектра — оценка разброса радиальной скорости в разрешаемом объёме луча. В модели учитывается разрешённый сдвиг скорости в пределах строба и ширины луча; шум приёмника и неразрешённая турбулентность реального сигнала не реконструируются.', 'Doppler spectrum width — an estimate of radial-velocity dispersion within the resolved radar pulse volume. The model accounts for resolved velocity shear across the range gate and beam footprint; receiver noise and unresolved turbulence in a real signal are not reconstructed.'),
  PHIDP: L('Дифференциальная фаза ΦDP, градусы: интеграл удельной дифференциальной фазы вдоль луча, рассчитанный как 2 × KDP × дальность. Это модельная оценка без фазового шума, развёртки и коррекции систематического смещения.', 'Differential phase ΦDP, degrees: the radial integral of specific differential phase, calculated as 2 × KDP × path length. This is a model estimate without phase noise, unfolding or system-bias correction.'),
  SHEAR: L('Модуль векторного сдвига ветра между 0 и 1 км над каждой точкой: √((u1−u0)²+(v1−v0)²), м/с. Это низкоуровневый bulk shear модели, а не измерение доплеровского градиента.', 'Magnitude of the vector wind difference between 0 and 1 km above each point: √((u1−u0)²+(v1−v0)²), m/s. This is the model’s low-level bulk shear, not a measured Doppler velocity gradient.'),
  NROT: L('Модельная оценка азимутального сдвига скорости. Ветер в соседних точках проецируется вдоль центрального луча, чтобы однородный ветер не создавал ложную пару у радара. Значения |NROT| около 1 и выше указывают на сильный сдвиг. Его могут создавать и вращение, и деформация потока. Нормировка зависит от дальности.', 'Model estimate of azimuthal velocity shear. Winds at neighbouring points are projected along the central beam to remove the false near-radar couplet from uniform flow. |NROT| around 1 or higher indicates strong shear. Rotation and flow deformation can both contribute. Normalization depends on range.'),
  TURB: L('Коэффициент вихревой вязкости Kₘ по схеме Smagorinsky–Lilly модели, м²/с, на высоте текущего луча. Это параметр подрешёточного перемешивания, а не прямое измерение турбулентной кинетической энергии.', 'Smagorinsky–Lilly eddy viscosity Kₘ from the model, m²/s, sampled at the current beam height. This is a subgrid mixing parameter, not a direct measurement of turbulent kinetic energy.'),
}

export function configureExtraProducts(ppi: PPI, product: string) {
  ppi.spectrum = product === 'W'
  ppi.phase = product === 'PHIDP'
  ppi.windShearMap = product === 'SHEAR'
  ppi.turbulenceMap = product === 'TURB'
  ppi.normalizedRotation = product === 'NROT'
}

export function extraValues(ppi: PPI, product: ExtraProduct): Float32Array {
  switch (product) {
    case 'W': return ppi.spectrumWidth
    case 'PHIDP': return ppi.phidp
    case 'SHEAR': return ppi.windShear
    case 'TURB': return ppi.turbulence
    case 'NROT': return ppi.nrot
  }
}
