import { serverMessageSchema, type ClientMessage, type ServerMessage } from "@drawx/protocol";

type Join = Extract<ClientMessage, { type: "join" }>;

export function connectToRoom(
  url: string,
  join: Join,
  handlers: {
    open: (socket: WebSocket) => void;
    receive: (message: ServerMessage, socket: WebSocket) => void;
    disconnect: (retryable: boolean) => boolean;
  },
) {
  let current: WebSocket | undefined;
  let retry: number | undefined;
  let attempts = 0;

  function connect() {
    const socket = new WebSocket(url);
    current = socket;
    let terminal = false;
    socket.onopen = () => {
      if (current !== socket) return;
      handlers.open(socket);
      socket.send(JSON.stringify(join));
    };
    socket.onmessage = event => {
      if (current !== socket || terminal) return;
      let raw: unknown;
      try {
        raw = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = serverMessageSchema.safeParse(raw);
      if (!parsed.success) return;
      if (parsed.data.type === "welcome") attempts = 0;
      if (parsed.data.type === "error") terminal = true;
      handlers.receive(parsed.data, socket);
    };
    socket.onclose = event => {
      if (current !== socket) return;
      current = undefined;
      // Reconnecting a replaced tab would repeatedly kick out its replacement.
      const retryable = !terminal && [1001, 1006, 1012, 1013].includes(event.code);
      if (!handlers.disconnect(retryable) || !retryable) return;
      const base = Math.min(10_000, 500 * 2 ** attempts++);
      retry = window.setTimeout(connect, base * (1 + Math.random() * .2));
    };
  }

  connect();
  return () => {
    window.clearTimeout(retry);
    const socket = current;
    current = undefined;
    socket?.close();
  };
}
