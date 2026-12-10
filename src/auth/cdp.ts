import WebSocket from 'ws';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface CdpResponse {
  id?: number;
  result?: unknown;
  error?: { message?: string };
}

interface CdpEvent {
  method?: string;
  params?: unknown;
}

interface EventListener {
  readonly method: string;
  readonly predicate: (params: Record<string, unknown>) => boolean;
  readonly resolve: (params: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/** 极简 Chrome DevTools Protocol 客户端。 */
export class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly listeners = new Set<EventListener>();

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', (data: WebSocket.RawData) => this.handleMessage(data.toString()));
    socket.on('close', () => this.failAll(new Error('浏览器调试连接已关闭')));
    socket.on('error', (error: Error) => this.failAll(error));
  }

  static async connect(wsUrl: string, timeoutMs = 10000): Promise<CdpConnection> {
    const socket = new WebSocket(wsUrl, { handshakeTimeout: timeoutMs });

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      socket.once('open', () => {
        socket.off('error', onError);
        resolve();
      });
      socket.once('error', onError);
    });

    return new CdpConnection(socket);
  }

  send<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T> {
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method };
    if (params) {
      payload.params = params;
    }
    if (sessionId) {
      payload.sessionId = sessionId;
    }

    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket.send(JSON.stringify(payload), (error?: Error) => {
        if (error) {
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  /** 等待指定事件首次满足条件，超时抛错。 */
  waitForEvent(
    method: string,
    predicate: (params: Record<string, unknown>) => boolean,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const listener: EventListener = {
        method,
        predicate,
        resolve: (params) => {
          clearTimeout(listener.timer);
          this.listeners.delete(listener);
          resolve(params);
        },
        reject: (error) => {
          clearTimeout(listener.timer);
          this.listeners.delete(listener);
          reject(error);
        },
        timer: setTimeout(() => {
          this.listeners.delete(listener);
          reject(new Error(`等待浏览器事件 ${method} 超时`));
        }, timeoutMs),
      };

      this.listeners.add(listener);
    });
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // 连接可能已被浏览器关闭，忽略
    }
  }

  private handleMessage(raw: string): void {
    let message: CdpResponse & CdpEvent;
    try {
      message = JSON.parse(raw) as CdpResponse & CdpEvent;
    } catch {
      return;
    }

    if (typeof message.method === 'string') {
      this.dispatchEvent(message.method, message.params);
      return;
    }

    if (typeof message.id !== 'number') {
      return;
    }

    const call = this.pending.get(message.id);
    if (!call) {
      return;
    }
    this.pending.delete(message.id);

    if (message.error) {
      call.reject(new Error(message.error.message ?? '浏览器调试调用失败'));
      return;
    }
    call.resolve(message.result);
  }

  private dispatchEvent(method: string, params: unknown): void {
    if (this.listeners.size === 0) {
      return;
    }

    const payload = (params ?? {}) as Record<string, unknown>;
    for (const listener of [...this.listeners]) {
      if (listener.method !== method) {
        continue;
      }
      try {
        if (listener.predicate(payload)) {
          listener.resolve(payload);
        }
      } catch {
        // 判定函数异常时忽略该事件
      }
    }
  }

  private failAll(error: Error): void {
    for (const call of this.pending.values()) {
      call.reject(error);
    }
    this.pending.clear();

    for (const listener of [...this.listeners]) {
      listener.reject(error);
    }
  }
}
