// DSH includes prereleases when matching ranges. List tested versions exactly,
// and exercise the original dependency versions even when npm finds newer patches.
const early = { cordis: '4.2.0', plugins: '1.2.0', schema: '3.20.0' }
const current = { cordis: '4.2.1', plugins: '1.2.1', schema: '3.20.1' }
const alpha = { cordis: '4.2.2-alpha.4', plugins: '1.2.2-alpha.4', schema: '3.20.2-alpha.4' }
const rc = { cordis: '4.3.0', plugins: '1.3.0', schema: '3.21.0', ptc: true }
export const dshHosts = {
  '0.3.0-rc.1': early,
  '0.3.0-rc.2': early,
  '0.3.0-rc.3': current,
  '0.3.0-rc.4': current,
  '0.3.0-rc.5': current,
  '0.4.0-alpha.1': { cordis: '4.2.2-alpha.3', plugins: '1.2.2-alpha.3', schema: '3.20.2-alpha.3' },
  '0.4.0-alpha.2': alpha,
  '0.4.0-alpha.3': alpha,
  '0.4.0-rc.1': rc,
  '0.4.0-rc.2': rc,
  '0.4.1-alpha.1': { cordis: '4.3.1-alpha.1', plugins: '1.3.1-alpha.1', schema: '3.21.1-alpha.1', ptc: true },
}
export const supportedDshVersions = Object.keys(dshHosts)

export const unsupportedDshVersions = [
  '0.0.1-rc.1', '0.2.2-rc.1', '0.2.2-rc.3', '0.2.2-rc.5', '0.2.2',
  '0.3.0-alpha.1', '0.3.0-rc.0', '0.3.0-rc.6', '0.3.0', '0.3.1-rc.1',
  '0.4.0-alpha.0', '0.4.0-alpha.4', '0.4.0-rc.0', '0.4.0-rc.3', '0.4.0',
  '0.4.1-alpha.0', '0.4.1-alpha.2', '0.4.1-rc.1', '0.4.1', '0.5.0-alpha.1',
]
