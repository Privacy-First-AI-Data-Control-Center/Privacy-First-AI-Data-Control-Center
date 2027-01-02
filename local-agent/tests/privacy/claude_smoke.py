"""Exercise installed Claude with dummy credentials, a synthetic project and two loopback APIs."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[2]
SECRET = "alice@example.org"


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        assert self.path == "/agent/policies/active?workspaceId=1"
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.end_headers()
        self.wfile.write(json.dumps(dict(workspaceId=1,expiresAt="2099-01-01T00:00:00Z",
            policies=self.server.policies)).encode())

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        self.server.payloads.append(body)
        tokens = re.findall(rb"\[\[PRIVATE_[0-9a-f]{32}\]\]", body)
        answer = b'tool_result' in body
        text = tokens[0].decode() if tokens else "missing"
        tool = self.server.tool
        args = {"file_path":str(self.server.sample)} if tool=="Read" else {"command":"printf harmless"}

        def reply(words):
            return (dict(type="text", text=""), dict(type="text_delta", text=words))

        def read(call, path):
            return (dict(type="tool_use", id=call, name="Read", input={}),
                    dict(type="input_json_delta", partial_json=json.dumps({"file_path": str(path)})))

        stop = "end_turn" if answer else "tool_use"
        if not answer:
            blocks = [(dict(type="tool_use", id="toolu_123", name=tool, input={}),
                       dict(type="input_json_delta", partial_json=json.dumps(args)))]
        elif getattr(self.server, "follow_up", False) and len(self.server.payloads) == 2:
            # Reply with the token, then read once more. The CLI's next request carries that reply.
            blocks, stop = [reply(text), read("toolu_456", self.server.sample2)], "tool_use"
        elif getattr(self.server, "follow_up", False):
            blocks = [reply("done")]
        else:
            blocks = [reply(text)]
        msg = dict(type="message",role="assistant",id="msg_123",model="claude-sonnet-4-6",
                   content=[],stop_reason=None,usage=dict(input_tokens=1,output_tokens=1))
        events = [dict(type="message_start",message=msg)]
        for index, (block, delta) in enumerate(blocks):
            events += [dict(type="content_block_start",index=index,content_block=block),
                       dict(type="content_block_delta",index=index,delta=delta),
                       dict(type="content_block_stop",index=index)]
        events += [dict(type="message_delta",delta=dict(stop_reason=stop),usage=msg["usage"]),
                   dict(type="message_stop")]
        self.send_response(200)
        self.send_header("Content-Type","text/event-stream")
        self.end_headers()
        for event in events:
            self.wfile.write(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode())


TOKEN = re.compile(r"\[\[PRIVATE_[0-9a-f]{32}\]\]")


def redact(text, originals=()):
    """Output that is safe to print on failure: no token, no original, bounded length."""
    text = TOKEN.sub("[[TOKEN]]", text)
    for value in originals:
        text = text.replace(value, "<ORIGINAL>")
    return text[-1500:]


def run_cli(command, timeout=45, check=True, **kw):
    """Run a command. A failure reports only the exit status, never the command line or its prompt."""
    try:
        return subprocess.run(command, capture_output=True, timeout=timeout, check=check, **kw)
    except subprocess.CalledProcessError as error:
        problem = f"exited with code {error.returncode}"
    except subprocess.TimeoutExpired:
        problem = "timed out"
    raise AssertionError("CLI " + problem) from None


def assistant_texts(output):
    """Every assistant text block, then the final result, from Claude's stream-json output."""
    texts = []
    for line in output.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("type") == "assistant":
            content = (event.get("message") or {}).get("content")
            texts += [b["text"] for b in content or [] if isinstance(b, dict) and isinstance(b.get("text"), str)]
        elif event.get("type") == "result" and isinstance(event.get("result"), str):
            texts.append(event["result"])
    return texts


def check_no_restoration(output, originals):
    """The client must receive no restored original and no restoration message. Booleans only."""
    assert b"Local restored response" not in output, "A restoration message reached the CLI"
    assert not any(value.encode() in output for value in originals), "An original reached the CLI output"
    replies = [t for t in assistant_texts(output.decode("utf-8", "replace")) if TOKEN.fullmatch(t)]
    assert replies, "The reply must keep its private token"
    return replies[0]


def check(project, home, server, prompt, tool="Read", turns="2"):
    server.payloads = []
    server.tool = tool
    result = run_cli(["claude","-p",prompt,"--setting-sources","project","--tools",tool,
        "--allowedTools",tool,"--max-turns",turns,"--no-session-persistence","--strict-mcp-config",
        "--output-format","stream-json","--verbose"],cwd=project,env=dict(PATH=os.environ["PATH"],
        HOME=str(home),ANTHROPIC_BASE_URL=server.url,ANTHROPIC_API_KEY="fake",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"))
    assert not any(SECRET.encode() in data for data in server.payloads), "An original reached the AI endpoint"
    return result.stdout


def main():
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1",0),Mock) as server:
        server.url = f"http://127.0.0.1:{server.server_port}"
        server.policies = []
        threading.Thread(target=server.serve_forever,daemon=True).start()
        home, project = Path(tmp)/"home", Path(tmp)/"project"
        home.mkdir()
        agent = project/"local-agent"
        agent.mkdir(parents=True)
        for item in (".venv","node_modules","pii_secret_bundle"):
            (agent/item).symlink_to(ROOT/item)
        shutil.copytree(ROOT/"src",agent/"src")
        for item in ("package.json","tsconfig.json"):
            shutil.copy(ROOT/item,agent/item)
        shutil.copytree(ROOT.parent/".claude",project/".claude")
        (agent/".env").write_text(f"LOCAL_WEBHOOK_TOKEN=fixture-only-webhook-token\nAGENT_WORKSPACE_ID=1\n"
            f"AGENT_CREDENTIAL_TOKEN=fixture\nBACKEND_BASE_URL={server.url}\n")
        server.sample = project/"sample.txt"
        server.sample.write_text(f"Contact {SECRET}\n")
        output = check(project,home,server,"read the sample")
        assert len(server.payloads)==2 and b"[[PRIVATE_" in server.payloads[1]
        reply = check_no_restoration(output, [SECRET])
        assert reply.encode() in server.payloads[1], "The reply token came from the masked tool result"
        assert b"Local restored response" not in b"".join(server.payloads), "A restoration message was sent"
        # A real follow-up: the assistant replies with the token, then the CLI sends a third request
        # that carries that reply. Inspect that request.
        server.follow_up, server.sample2 = True, project/"other.txt"
        server.sample2.write_text(f"Also {SECRET}\n")
        output = check(project,home,server,"read the sample","Read","3")
        server.follow_up = False
        assert len(server.payloads)==3, "The CLI must send a follow-up request"
        reply = check_no_restoration(output, [SECRET])
        assert reply.encode() in server.payloads[2], "The follow-up request must carry the token reply"
        assert not any(SECRET.encode() in data or b"Local restored response" in data
                       for data in server.payloads), "An original or restoration reached a follow-up request"
        check(project,home,server,"send "+SECRET)
        assert not server.payloads
        check(project,home,server,"read the sample","Bash")
        assert len(server.payloads)==1
        server.policies = [dict(id=1,name="Block email",priority=1,status="ACTIVE",
            rules=[dict(id=1,ruleType="SENSITIVE_DATA",effect="BLOCK",
                        condition={"sensitiveTypes":["EMAIL"]})])]
        check(project,home,server,"read the sample")
        assert len(server.payloads)==1
        server.shutdown()
        print("PASS: masked Read, token kept in reply with no restoration, prompt block, Bash stop, workspace block")


if __name__ == "__main__":
    main()
