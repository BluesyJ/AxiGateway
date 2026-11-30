// The console, permissions demo, model workbench and fake provider use adjacent ports.
const port = Number(process.env.AXI_BROWSER_BASE_PORT ?? 18789);
if (!Number.isInteger(port) || port < 1024 || port > 65532) {
  throw new Error("Invalid AXI_BROWSER_BASE_PORT");
}
const origin = (n: number) => `http://127.0.0.1:${n}`;
export const fixtures = {
  consolePort: port,
  console: origin(port),
  demoPort: port + 1,
  demo: origin(port + 1),
  models: origin(port + 2),
  provider: origin(port + 3),
};
