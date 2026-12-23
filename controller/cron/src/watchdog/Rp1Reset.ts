// Linux GPIO sysfs ABI, on Walker's balenaOS kernel. Only the independent
// watchdog drives RESET. The scheduler must not release it during a restart.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'

export class Rp1Reset {
  private ports: string[] = []
  constructor(pins: number[], low: boolean, root = '/sys/class/gpio') {
    const text = (p: string) => readFileSync(p, 'utf8').trim()
    const chips = readdirSync(root).filter(n => /^gpiochip\d+$/.test(n) && text(join(root,n,'label')) === 'pinctrl-rp1')
    if (chips.length !== 1 || pins.length !== 1 || pins[0] !== 16) throw Error('Expected Walker RP1 GPIO16')
    const chip = join(root,chips[0])
    const base = Number(text(join(chip,'base'))), count = Number(text(join(chip,'ngpio')))
    if (!Number.isInteger(base) || base < 0 || !Number.isInteger(count) || count <= 16) throw Error('Invalid RP1 chip range')
    const id = String(base + 16), port = join(root,'gpio'+id)
    if (!existsSync(port)) writeFileSync(join(root,'export'),id)
    // Set direction and level as a single operation.
    writeFileSync(join(port,'direction'),low ? 'low' : 'high')
    if (text(join(port,'direction')) !== 'out' || text(join(port,'active_low')) !== '0') throw Error('GPIO16 failed output configuration')
    this.ports.push(port)
    this.drive(low)
  }
  drive(low: boolean) {
    const level = low ? '0' : '1'
    for (const port of this.ports) {
      writeFileSync(join(port,'value'),level)
      if (readFileSync(join(port,'value'),'utf8').trim() !== level) throw Error('GPIO16 RESET level mismatch')
    }
  }
}
