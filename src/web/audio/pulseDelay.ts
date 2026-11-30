// Plays the beat pulse back later than the music (the Beat Offset setting), so the glow can line up with the car's
// own lights when those run behind the app.

const SIZE = 512 // over 2 s of samples, even on a 144 Hz screen

export class PulseDelay {
  private times = new Float64Array(SIZE)
  private bass = new Float32Array(SIZE)
  private beats = new Uint8Array(SIZE)
  private written = 0
  private read = 0
  private last = 0

  push(at: number, bass: number, beat: boolean) {
    const i = this.written % SIZE
    this.times[i] = at
    this.bass[i] = bass
    this.beats[i] = beat ? 1 : 0
    this.written++
  }

  /** The pulse as of time `at`. A beat is reported once, even when several samples go by between calls. */
  at(at: number): { bass: number; beat: boolean } {
    this.read = Math.max(this.read, this.written - SIZE)
    let beat = false
    while (this.read < this.written && this.times[this.read % SIZE] <= at) {
      this.last = this.bass[this.read % SIZE]
      beat ||= this.beats[this.read % SIZE] === 1
      this.read++
    }
    return { bass: this.last, beat }
  }
}
