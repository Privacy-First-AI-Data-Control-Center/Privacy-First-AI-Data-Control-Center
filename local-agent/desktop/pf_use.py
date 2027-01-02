"""Linux client for a separately enabled, human-approved local broker."""
import hashlib
import os
import re
import socket
import stat
import sys


def request(service, reference):
    if service not in ('github-profile', 'openai-models', 'custom'):
        raise ValueError('Unsupported service')
    if re.fullmatch(r'\[\[PRIVATE_(?:SECRET_KEY|AUTH_TOKEN)_[a-f0-9]{32}\]\]', reference):
        reference = hashlib.sha256(reference.encode('ascii')).hexdigest()[:12]
    if not re.fullmatch('[a-f0-9]{12}', reference):
        raise ValueError('Invalid reference')
    root = os.environ['XDG_RUNTIME_DIR']
    info = os.lstat(root)
    if (os.path.realpath(root) != root or not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise PermissionError('Unsafe directory')
    path = os.path.join(root, 'pf-use.sock')
    sock = os.lstat(path)
    if not stat.S_ISSOCK(sock.st_mode) or sock.st_uid != os.getuid() or sock.st_mode & 0o077:
        raise PermissionError('Unsafe socket')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(31)
        client.connect(path)
        client.sendall(f'{service} {reference}\n'.encode('ascii'))
        with client.makefile('rb') as stream:
            reply = stream.read(10)
    if not re.fullmatch(rb'HTTP [1-5][0-9]{2}\n', reply):
        raise PermissionError('Not approved')
    return int(reply[5:8])


if __name__ == '__main__':
    try:
        print('HTTP', request(*sys.argv[1:]))
    except Exception:
        sys.exit('Request denied or broker unavailable')
