export function listNetworkUrls(interfaces, port) {
  const addresses = Object.values(interfaces)
    .flat()
    .filter((entry) => entry && entry.family === "IPv4" && !entry.internal)
    .map((entry) => entry.address);
  return [`http://localhost:${port}`, ...addresses.map((address) => `http://${address}:${port}`)];
}
