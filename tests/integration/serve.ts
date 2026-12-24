import { fixture } from './fixture.ts'
const app = await fixture(4178)
console.log(app.base)
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void app.close())
