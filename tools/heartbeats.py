from pymavlink import mavutil
import time

ports = [5760, 5770, 5780]
conns = []

for p in ports:
    conn = mavutil.mavlink_connection(f"tcp:127.0.0.1:{p}")
    conns.append(conn)

while True:
    for conn in conns:
        msg = conn.recv_match(type = "HEARTBEAT", blocking=False)
        if msg is None: continue
        print(msg.get_srcSystem(), '|', mavutil.mavlink.enums["MAV_TYPE"][msg.type].name, '|', mavutil.mode_string_v10(msg), '|', 'armed:', "yes" if msg.base_mode & 128 else "no")
    time.sleep(0.01)
