"""Export the detector to ONNX and check that it matches PyTorch.

Weights are stored in half precision and widened when the model is loaded, so
that the file is half as large while the arithmetic stays the same.
"""

import sys

import numpy as np
import onnx
import torch
from onnx import TensorProto, helper, numpy_helper

from model import Detector
from reader import load
from synth import SIZE, sample



def halve(path):
    model = onnx.load(path)
    graph, casts = model.graph, []
    for weight in graph.initializer:
        if weight.data_type != TensorProto.FLOAT or np.prod(weight.dims) < 64:
            continue
        name, values = weight.name, numpy_helper.to_array(weight)
        assert np.abs(values).max() < np.finfo(np.float16).max, name
        weight.CopyFrom(numpy_helper.from_array(values.astype(np.float16), name + "_half"))
        casts.append(helper.make_node("Cast", [name + "_half"], [name], to=TensorProto.FLOAT))
    nodes = [*casts, *graph.node]
    del graph.node[:]
    graph.node.extend(nodes)
    # The exporter notes where in the source, and on whose disk, each node arose.
    del model.metadata_props[:], graph.metadata_props[:]
    for part in (*graph.node, *graph.input, *graph.output, *graph.value_info, *graph.initializer):
        del part.metadata_props[:]
        part.doc_string = ""
    onnx.checker.check_model(model)
    onnx.save(model, path)


source, dest = sys.argv[1:3]
net = Detector()
net.load_state_dict(torch.load(source, map_location="cpu"))
net.eval()
torch.onnx.export(
    net, (torch.zeros(1, 1, SIZE, SIZE),), dest, input_names=["image"],
    output_names=["maps"], dynamo=True, external_data=False,
    dynamic_shapes={"x": {2: 8 * torch.export.Dim("rows"), 3: 8 * torch.export.Dim("columns")}},
)  # fmt: skip
halve(dest)
x = sample(1)[0][None, None].astype(np.float32)
torch_net, onnx_net = load(source), load(dest)
# The strips around the board have shapes of their own.
for part in (x, x[..., :256], x[..., :256, :]):
    gap = np.abs(torch_net(part) - onnx_net(part)).max()
    assert gap < 5e-2, gap
    print(part.shape[2:], "max difference", gap)
