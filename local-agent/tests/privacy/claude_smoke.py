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
        block = (dict(type="text", text="") if answer else
                 dict(type="tool_use", id="toolu_123", name=tool, input={}))
        delta = (dict(type="text_delta",text=text) if answer else
                 dict(type="input_json_delta",partial_json=json.dumps(args)))
        msg = dict(type="message",role="assistant",id="msg_123",model="claude-sonnet-4-6",
                   content=[],stop_reason=None,usage=dict(input_tokens=1,output_tokens=1))
        events = [
            dict(type="message_start",message=msg),
            dict(type="content_block_start",index=0,content_block=block),
            dict(type="content_block_delta",index=0,delta=delta),
            dict(type="content_block_stop",index=0),
            dict(type="message_delta",delta=dict(stop_reason="end_turn" if answer else "tool_use"),
                 usage=msg["usage"]),dict(type="message_stop")]
        self.send_response(200)
        self.send_header("Content-Type","text/event-stream")
        self.end_headers()
        for event in events:
            self.wfile.write(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode())


def check(project, home, server, prompt, tool="Read"):
    server.payloads = []
    server.tool = tool
    result = subprocess.run(["claude","-p",prompt,"--setting-sources","project","--tools",tool,
        "--allowedTools",tool,"--max-turns","2","--no-session-persistence","--strict-mcp-config",
        "--output-format","stream-json","--verbose"],cwd=project,env=dict(PATH=os.environ["PATH"],
        HOME=str(home),ANTHROPIC_BASE_URL=server.url,ANTHROPIC_API_KEY="fake",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"),capture_output=True,timeout=45,check=True)
    assert not any(SECRET.encode() in data for data in server.payloads)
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
        assert b"Local restored response" in output and SECRET.encode() in output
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
        print("PASS: masked Read, local restoration, prompt block, Bash stop, workspace block")


if __name__ == "__main__":
    main()
