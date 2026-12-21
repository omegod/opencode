import { Rpc } from "@opencode/core/rpc"
import { ComputerUseSession } from "@opencode/core/tool/computer-use/session"
import { RpcError, RpcInternalError } from "@opencode/protocol/errors"
import { Effect, Redacted } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

export const RpcHandler = HttpApiBuilder.group(Api, "server.rpc", (handlers) =>
  handlers.handle("rpc.call", ({ params, payload, request }) =>
    Effect.gen(function* () {
      const rpc = yield* Rpc.Service
      const call = rpc.call(params.rpcID, params.method, payload.input)
      if (params.rpcID === ComputerUseSession.rpcID) {
        // The ordinary service credential is also available to Code Mode and paired clients.
        const computer = yield* ComputerUseSession.Service
        const trusted = computer.options !== undefined && request.headers["x-rune-cua-desktop"] === Redacted.value(computer.options.desktop)
        const output = yield* call.pipe(Effect.provideService(ComputerUseSession.Desktop, trusted))
        return output === undefined ? {} : { output }
      }
      const output = yield* call
      return output === undefined ? {} : { output }
    }).pipe(
      Effect.mapError((error) =>
        error.type === "rpc.invalid_output" || error.type === "rpc.internal"
          ? new RpcInternalError({ type: error.type, message: error.message })
          : new RpcError({
              type: error.type,
              message: error.message,
              ...(error.data === undefined ? {} : { data: error.data }),
            }),
      ),
      // Defects outside handler execution are still logged, never echoed to the client.
      Effect.catchDefect((defect) =>
        Effect.logError("rpc call failed", { rpc: params.rpcID, method: params.method, defect }).pipe(
          Effect.andThen(Effect.fail(new RpcInternalError({ type: "rpc.internal", message: "RPC call failed" }))),
        ),
      ),
    ),
  ),
)
