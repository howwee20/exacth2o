"""The real relay agent with pretend outputs. Tests only; it never touches GPIO."""
import os
import sys
import types
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
record = Path(os.environ['FAKE_RELAY_LOG'])


def log(text):
    with record.open('a') as f: f.write(text + '\n')


fake = types.ModuleType('lgpio')
fake.gpiochip_open = lambda chip: 1
fake.gpio_get_chip_info = lambda handle: (0, 54, 'gpiochip0', 'fake-chip')
fake.gpio_claim_output = lambda handle, pin, level: 0
fake.gpio_write = lambda handle, pin, level: (log(f'{pin}={level}'), 0)[1]
fake.gpiochip_close = lambda handle: 0
sys.modules['lgpio'] = fake
import gpio_relay_agent
try: gpio_relay_agent.serve()
except KeyboardInterrupt: pass
