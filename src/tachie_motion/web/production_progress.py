"""Map production work units to the existing nonblocking progress registry."""


class ProductionProgress:
    def __init__(self, registry, token):
        self.registry = registry
        self.token = token
        self.total = 1
        self.index = 0
        self.label = ""

    def item(self, label):
        self.index += 1
        self.label = label
        self.update(self.token, "照合中", 0)

    def kind(self, token):
        # Each MOV is staged, only the entire production enters finalization.
        return "batch"

    def check(self, token):
        self.registry.check(token)

    def update(self, token, stage, percent, frames=0, frame_total=0):
        value = 3 + 90 * ((self.index - 1) * 100 + percent) // (100 * self.total)
        self.registry.update(token, f"{self.index}/{self.total}　{self.label}　{stage}",
                             value, frames, frame_total, reset_frames=not frame_total,
                             position=(self.index, self.total))

    def frame(self, written, total):
        self.update(self.token, "待機MOVを生成中", 20 + 55 * written // total, written, total)
