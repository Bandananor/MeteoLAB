declare module 'seek-bzip' {
  export default { decode(input: Uint8Array, output: { writeByte(value: number): void }, multistream?: boolean): void }
}
