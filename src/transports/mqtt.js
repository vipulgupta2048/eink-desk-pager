// MQTT, for people who already run a broker (Home Assistant folks, mostly).
// The `mqtt` package is optional: `npm install mqtt` on the Pi to use this.

export function createMqttTransport({ url = 'mqtt://localhost:1883', topic = 'deskpager/packets', username, password } = {}) {
  let client = null;
  return {
    name: 'mqtt',
    async start(onPacket, { log = () => {} } = {}) {
      let mqtt;
      try {
        mqtt = await import('mqtt');
      } catch {
        throw new Error('mqtt transport needs the "mqtt" package: npm install -g mqtt if deskpager is installed globally, or npm install mqtt in the deskpager folder');
      }
      client = (mqtt.default ?? mqtt).connect(url, { username, password });
      client.on('connect', () => {
        client.subscribe(topic, { qos: 1 });
        log(`mqtt: subscribed to ${topic} on ${url}`);
      });
      client.on('error', (err) => log(`mqtt: ${err.message}`));
      client.on('message', async (_topic, payload) => {
        const text = payload.toString();
        try {
          await onPacket(text.trim().startsWith('{') ? JSON.parse(text) : { body: text }, { transport: 'mqtt' });
        } catch (err) {
          log(`mqtt: dropped message: ${err.message}`);
        }
      });
    },
    async stop() {
      await new Promise((resolve) => (client ? client.end(false, {}, resolve) : resolve()));
    },
  };
}
