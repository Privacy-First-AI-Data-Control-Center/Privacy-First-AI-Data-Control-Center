import sys
import gi
gi.require_version('Secret', '1')
from gi.repository import Secret

schema = Secret.Schema.new('org.privacyfirst.LocalAgent', Secret.SchemaFlags.NONE,
                           {'slot': Secret.SchemaAttributeType.STRING})
attrs = {'slot': sys.argv[2]}
if sys.argv[1] == 'read':
    sys.stdout.write(Secret.password_lookup_sync(schema, attrs, None) or '')
elif sys.argv[1] == 'save':
    value = sys.stdin.read()
    if not value or not Secret.password_store_sync(schema, attrs, Secret.COLLECTION_DEFAULT,
            'Privacy First Agent: ' + attrs['slot'], value, None):
        sys.exit(1)
elif sys.argv[1] == 'clear':
    if not Secret.password_clear_sync(schema, attrs, None):
        sys.exit(1)
else:
    sys.exit(2)