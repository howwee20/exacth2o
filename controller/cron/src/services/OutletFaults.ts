import { readFileSync, renameSync, writeFileSync } from 'fs'

export type OutletFault = { relayAddress: number; address: number; reason: string; at: string }

/**
 * Outlets whose last close could not be confirmed.
 *
 * A fault belongs to one outlet, never to the machine: automatic watering skips that outlet and
 * every other outlet carries on. It is cleared by the next watering a person starts on that
 * outlet that closes cleanly, which shows the relay answering again. Kept in a file so a restart
 * does not forget it.
 */
export class OutletFaults {
  private readonly faults = new Map<string, OutletFault>()

  constructor(private readonly file: string | null = null) {
    if (!file) return
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      for (const fault of Array.isArray(saved) ? saved : []) {
        if (Number.isInteger(fault?.relayAddress) && Number.isInteger(fault?.address)) {
          this.faults.set(this.key(fault.relayAddress, fault.address), {
            relayAddress: fault.relayAddress, address: fault.address, reason: String(fault.reason || 'close unconfirmed'), at: String(fault.at || ''),
          })
        }
      }
    } catch {
      // No file yet, or one that cannot be read: nothing is known to be faulted.
    }
  }

  private key(relayAddress: number, address: number) {
    return `${relayAddress}:${address}`
  }

  private save() {
    if (!this.file) return
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list()), { mode: 0o600 })
      renameSync(`${this.file}.tmp`, this.file)
    } catch (error) {
      console.error('Outlet faults could not be saved', error)
    }
  }

  record(relayAddress: number, address: number, reason: string) {
    if (!Number.isInteger(relayAddress) || !Number.isInteger(address)) return
    this.faults.set(this.key(relayAddress, address), { relayAddress, address, reason: reason.slice(0, 300), at: new Date().toISOString() })
    this.save()
  }

  /** True when a fault was there to clear. */
  clear(relayAddress: number, address: number): boolean {
    const cleared = this.faults.delete(this.key(relayAddress, address))
    if (cleared) this.save()
    return cleared
  }

  get(relayAddress: number, address: number): OutletFault | null {
    return this.faults.get(this.key(relayAddress, address)) ?? null
  }

  list(): OutletFault[] {
    return [...this.faults.values()]
  }
}
