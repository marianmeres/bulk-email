/**
 * Minimal plaintext SMTP server for tests: accepts everything, records each
 * message's envelope + DATA. No TLS, no AUTH (nodemailer only sends AUTH when
 * the server advertises it, and it falls back to plaintext when STARTTLS is
 * not advertised).
 *
 * Binds `127.0.0.1` on an OS-assigned port (`port: 0`).
 */
import { type AddressInfo, createServer, type Socket } from "node:net";

export interface FakeSmtpMessage {
	from: string;
	to: string[];
	data: string;
}

export interface FakeSmtpServer {
	port: number;
	messages: FakeSmtpMessage[];
	/**
	 * Decide per message whether to reject it with a transient 451 at the
	 * `DATA` terminator. Default: accept everything.
	 */
	failIf: (envelope: { from: string; to: string[] }) => boolean;
	/**
	 * Awaited before the reply to a message's `DATA` terminator, so a test can hold
	 * a send in flight. Default: none (reply at once).
	 */
	holdData?: () => Promise<void>;
	close(): Promise<void>;
}

export async function startFakeSmtp(): Promise<FakeSmtpServer> {
	const messages: FakeSmtpMessage[] = [];
	const sockets = new Set<Socket>();

	function handle(socket: Socket): void {
		sockets.add(socket);
		socket.setEncoding("utf8");
		const write = (s: string) => {
			if (!socket.destroyed) socket.write(s + "\r\n");
		};
		let buf = "";
		let inData = false;
		let from = "";
		let to: string[] = [];
		let data: string[] = [];

		socket.on("error", () => {
			// connection reset etc. — fine for a test double
		});
		socket.on("close", () => sockets.delete(socket));
		socket.on("data", (chunk: string) => {
			buf += chunk;
			for (let idx = buf.indexOf("\r\n"); idx >= 0; idx = buf.indexOf("\r\n")) {
				const line = buf.slice(0, idx);
				buf = buf.slice(idx + 2);
				if (inData) {
					if (line === ".") {
						inData = false;
						const message = { from, to, data: data.join("\r\n") };
						const reply = () => {
							if (server.failIf({ from: message.from, to: message.to })) {
								write("451 4.3.0 Temporary failure, try again");
							} else {
								messages.push(message);
								write("250 2.0.0 OK queued");
							}
						};
						if (server.holdData) void server.holdData().then(reply);
						else reply();
						from = "";
						to = [];
						data = [];
					} else {
						data.push(line.startsWith("..") ? line.slice(1) : line);
					}
					continue;
				}
				const cmd = line.split(" ")[0].toUpperCase();
				switch (cmd) {
					case "EHLO":
						write("250-fake.test\r\n250 8BITMIME");
						break;
					case "HELO":
						write("250 fake.test");
						break;
					case "MAIL":
						from = line.slice(line.indexOf(":") + 1).trim();
						write("250 2.1.0 OK");
						break;
					case "RCPT":
						to.push(line.slice(line.indexOf(":") + 1).trim());
						write("250 2.1.5 OK");
						break;
					case "DATA":
						inData = true;
						write("354 End data with <CR><LF>.<CR><LF>");
						break;
					case "RSET":
						from = "";
						to = [];
						data = [];
						write("250 2.0.0 OK");
						break;
					case "NOOP":
						write("250 2.0.0 OK");
						break;
					case "QUIT":
						write("221 2.0.0 Bye");
						socket.end();
						return;
					default:
						write("502 5.5.2 Command not implemented");
				}
			}
		});
		write("220 fake.test ESMTP");
	}

	const listener = createServer(handle);
	await new Promise<void>((resolve, reject) => {
		listener.once("error", reject);
		listener.listen(0, "127.0.0.1", () => resolve());
	});
	const port = (listener.address() as AddressInfo).port;

	async function close(): Promise<void> {
		for (const s of sockets) s.destroy();
		await new Promise<void>((resolve) => listener.close(() => resolve()));
	}

	const server: FakeSmtpServer = { port, messages, failIf: () => false, close };
	return server;
}
