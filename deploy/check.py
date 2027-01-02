"""Check both rendered stacks without starting containers or creating secrets."""
import json
from pathlib import Path
import subprocess

here = Path(__file__).resolve().parent
assert (here / 'stack').is_file(), 'missing stack launcher'
for args, ports, origin in [([], [('127.0.0.1', '8080')], 'http://127.0.0.1:8080'),
                            (['console.example.org'], [('', '80'), ('', '443')], 'https://console.example.org')]:
    model = json.loads(subprocess.check_output(['sh', 'stack', 'config', *args], cwd=here))
    services = model['services']
    assert [(p.get('host_ip', ''), p['published']) for p in services['edge']['ports']] == ports
    assert all('ports' not in s for k, s in services.items() if k != 'edge')
    for name in ['edge', 'web', 'ui', 'api', 'db']:
        assert services[name]['healthcheck']['test']
        assert services[name]['restart'] == 'unless-stopped'
    env = services['api']['environment']
    assert env['CORS_ORIGINS'] == origin and env['TYPEORM_MIGRATIONS_RUN'] == 'true'
    assert 'JWT_SECRET' not in env and 'DATABASE_URL' not in env
    assert services['api']['depends_on']['db']['condition'] == 'service_healthy'
    print(origin, 'OK')
for bad in ['https://example.org', 'localhost', 'evil.example/path', 'foo.example:80', '127.0.0.1', '']:
    assert subprocess.run(['sh', 'stack', 'config', bad], cwd=here, capture_output=True).returncode == 2
print('invalid host rejection OK')
