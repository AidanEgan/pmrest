import { startExampleApp } from "./server.js"

const server = await startExampleApp(Number(process.env.PORT ?? "3000"))
const address = server.address()
if (!address || typeof address === "string") throw new Error("Expected a TCP address")

console.log(`Editor available at http://localhost:${address.port}/`)
console.log(`pmrest API available at http://localhost:${address.port}/pmrest`)
