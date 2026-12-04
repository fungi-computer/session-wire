import type { Message } from "@earendil-works/pi-ai";
import {
  createSessionClient,
  type Session,
  type SessionAgent,
  type SessionCapabilities,
  type SessionMessage,
} from "@fungi.computer/session-wire";
export const connect = (baseUrl: string): SessionAgent =>
  createSessionClient({ baseUrl });
export const inspect = (agent: SessionAgent): Promise<SessionCapabilities> =>
  agent.capabilities();
export const open = (agent: SessionAgent, id: string): Session =>
  agent.session(id);
export const modelMessage = (message: SessionMessage): Message => message.value;
export const nativeMessage = (message: Message): SessionMessage["value"] =>
  message;
