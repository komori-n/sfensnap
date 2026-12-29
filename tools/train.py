"""Train the detector on endless synthetic samples for a fixed time budget."""

import argparse
import math
import time

import cv2
import numpy as np
import torch
from torch.nn import functional as F
from torch.utils.data import DataLoader, Dataset

from model import STRIDE, Detector
from synth import SIZE, sample

N = SIZE // STRIDE


def target(labels):
    """Class, orientation and size maps; -1 marks ignored class pixels."""
    cls = np.zeros((N, N), np.int64)
    aux = np.zeros((2, N, N), np.float32)
    for ring in (True, False):
        for x, y, size, name, rot in labels:
            if name < 0:
                h, cy, cx = int(size * 0.6 / STRIDE) + 1, int(y / STRIDE), int(x / STRIDE)
                cls[max(0, cy - h) : cy + h + 1, max(0, cx - h) : cx + h + 1] = -1
                continue
            cx, cy = int(x / STRIDE), int(y / STRIDE)
            r = 2 if ring else (1 if size >= 14 else 0)
            area = np.s_[max(0, cy - r) : cy + r + 1, max(0, cx - r) : cx + r + 1]
            if ring:
                cls[area] = -1
            else:
                cls[area] = name
                aux[0][area] = rot
                aux[1][area] = math.log(size / 16)
    return cls, aux


class Stream(Dataset):
    def __init__(self, start, length):
        self.start, self.length = start, length

    def __len__(self):
        return self.length

    def __getitem__(self, i):
        cv2.setNumThreads(1)
        image, labels = sample(self.start + i)
        return image[None], *target(labels)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--minutes", type=float, default=30)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--batch", type=int, default=48)
    parser.add_argument("--seed", type=int, default=10**6)
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--init")
    parser.add_argument("--out", default="data/detector.pt")
    args = parser.parse_args()
    torch.set_num_threads(2)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    torch.backends.cudnn.benchmark = True
    net = Detector().to(device, memory_format=torch.channels_last)
    if args.init:
        old, new = torch.load(args.init, map_location=device), net.state_dict()
        for key, value in old.items():
            if value.shape != new[key].shape:
                # Classes are only ever appended, before the two extra maps.
                grown = new[key].clone()
                grown[: len(value) - 2], grown[-2:] = value[:-2], value[-2:]
                old[key] = grown
        net.load_state_dict(old)
    mean_net = torch.optim.swa_utils.AveragedModel(net, multi_avg_fn=torch.optim.swa_utils.get_ema_multi_avg_fn(0.998), use_buffers=True)
    opt = torch.optim.AdamW(net.parameters(), args.lr, weight_decay=1e-2)
    begin, step, mean = time.time(), 0, None
    loader = DataLoader(
        Stream(args.seed, 10**7), args.batch, num_workers=args.workers, prefetch_factor=4,
        pin_memory=device == "cuda",
    )
    for x, cls, aux in loader:
        done = (time.time() - begin) / 60 / args.minutes
        if done >= 1:
            break
        for group in opt.param_groups:
            group["lr"] = args.lr * min(1, (step + 1) / 200) * (0.01 + 0.99 * (1 + math.cos(math.pi * done)) / 2)
        x, cls, aux = (t.to(device, non_blocking=True) for t in (x, cls, aux))
        with torch.autocast(device, torch.bfloat16, enabled=device == "cuda"):
            out = net(x.float().contiguous(memory_format=torch.channels_last))
        out = out.float()
        loss_map = F.cross_entropy(out[:, :-2], cls, ignore_index=-1, reduction="none")
        fg = cls > 0
        bg = cls == 0
        # Background keeps only its hardest pixels, matching foreground area.
        hard = loss_map[bg].topk(min(int(fg.sum()) * 2 + 1, int(bg.sum()))).values
        loss = loss_map[fg].mean() + hard.mean()
        loss = loss + F.binary_cross_entropy_with_logits(out[:, -2][fg], aux[:, 0][fg])
        loss = loss + F.smooth_l1_loss(out[:, -1][fg], aux[:, 1][fg])
        opt.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(net.parameters(), 5)
        opt.step()
        mean_net.update_parameters(net)
        step += 1
        mean = loss.item() if mean is None else mean * 0.98 + loss.item() * 0.02
        if step % 50 == 0:
            hit = (out[:, :-2].argmax(1)[fg] == cls[fg]).float().mean().item()
            print(f"{step} {time.time() - begin:.0f}s loss {mean:.4f} fg-acc {hit:.4f}", flush=True)
        if step % 500 == 0:
            torch.save(mean_net.module.state_dict(), args.out)
    torch.save(mean_net.module.state_dict(), args.out)


if __name__ == "__main__":
    main()
