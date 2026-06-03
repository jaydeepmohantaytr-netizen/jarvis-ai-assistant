"""Throwaway test: connect to the voice helper, print its events, and ask it to
speak — verifies the WebSocket bridge + TTS path without needing a microphone."""
import asyncio
import json

import websockets


async def main():
    uri = "ws://127.0.0.1:8765"
    ws = None
    for _ in range(40):
        try:
            ws = await websockets.connect(uri)
            break
        except Exception:
            await asyncio.sleep(0.5)
    if not ws:
        print("COULD NOT CONNECT"); return
    print("CONNECTED")

    async def reader():
        try:
            async for m in ws:
                print("EVENT:", m, flush=True)
        except Exception:
            pass

    t = asyncio.create_task(reader())
    await asyncio.sleep(6)
    print(">> sending speak", flush=True)
    await ws.send(json.dumps({"type": "speak",
                              "text": "Voice bridge confirmed. Jarvis is now connected."}))
    await asyncio.sleep(7)
    t.cancel()
    await ws.close()
    print("WSTEST DONE")


asyncio.run(main())
