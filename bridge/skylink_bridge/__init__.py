"""skylink bridge: MAVLink from the copters in, clean state out."""
import os

# Send MAVLink 2 (pymavlink reads this when it is first imported).
os.environ.setdefault("MAVLINK20", "1")
