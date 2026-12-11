import { Palettes as SharedPalettes } from './palettes'

export * from './palettes'

/** IRAM keeps its own palette preferences. */
export class Palettes extends SharedPalettes {
  constructor(storage?: Pick<Storage, 'getItem' | 'setItem'> | null) {
    super(storage, 'meteolab-iram-palettes')
  }
}
