class LinkQuality:
    WINDOW_S = 5.0

    def __init__(self):         
        self.LAST_HEARTBEAT_TIME = None
        self.LAST_PACKAGE_ID = None
        self.packets = []

    def on_heartbeat(self, now):       
        self.LAST_HEARTBEAT_TIME = now

    def _forget_old(self, now):
        self.packets = [p for p in self.packets if p[0] >= now - self.WINDOW_S]

    def loss_percent(self, now):
        self._forget_old(now)

        received = len(self.packets)
        lost = sum(p[1] for p in self.packets)

        if received + lost == 0: 
            return 0.0 
        return lost / (received + lost) * 100

    def on_packet(self, seq, now): 
        if self.LAST_PACKAGE_ID is None:
            lost = 0
        else:
            lost = (seq - (self.LAST_PACKAGE_ID + 1) % 256) % 256
        self.packets.append((now, lost))
        self.LAST_PACKAGE_ID = seq
        self._forget_old(now)

    def heartbeat_age(self, now): 
        if self.LAST_HEARTBEAT_TIME is None:
            return None
        return now - self.LAST_HEARTBEAT_TIME

    def reset(self): 
        self.LAST_PACKAGE_ID = None
        
        
        