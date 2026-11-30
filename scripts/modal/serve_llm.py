"""
CIVIC-KALKI — our own chat model on Modal (experimental, branch only).

Serves an open-weight model (default Qwen2.5-7B-Instruct) through vLLM's
OpenAI-compatible API, so the backend can use it with AI_PROVIDER=openai.

One-time setup (on your own machine, not in the repo):
    pip install modal
    modal setup                                   # log in
    modal secret create civic-kalki-llm LLM_API_KEY=<long random string>

Deploy:
    modal deploy scripts/modal/serve_llm.py

Modal prints a URL like https://<workspace>--civic-kalki-llm-serve.modal.run
Then in backend/.env:
    AI_PROVIDER=openai
    AI_BASE_URL=https://<workspace>--civic-kalki-llm-serve.modal.run/v1
    AI_API_KEY=<the same long random string>
    AI_MODEL=civic-llm
and check it with `npm run ai:check`.

Cost and cold starts: the GPU shuts down after SCALEDOWN_SECONDS idle, so the
first request after a pause waits for the model to load (tens of seconds to
minutes). The chat gives up after 8 s and answers by rules, so warm the server
before a demo: run `npm run ai:check` a couple of minutes before you start.
Free credits are monthly; a GPU left warm all day uses them up.
"""

import os
import subprocess

import modal

MODEL = os.environ.get("CIVIC_LLM_MODEL", "Qwen/Qwen2.5-7B-Instruct")
SERVED_NAME = "civic-llm"
GPU = os.environ.get("CIVIC_LLM_GPU", "L4")
SCALEDOWN_SECONDS = 300
PORT = 8000

image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("vllm==0.9.2", "huggingface_hub[hf_transfer]==0.33.4")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1"})
)

# Model weights and compiled kernels are kept between starts, so only the first
# deploy downloads them.
hf_cache = modal.Volume.from_name("civic-kalki-hf-cache", create_if_missing=True)
vllm_cache = modal.Volume.from_name("civic-kalki-vllm-cache", create_if_missing=True)

app = modal.App("civic-kalki-llm")


@app.function(
    image=image,
    gpu=GPU,
    scaledown_window=SCALEDOWN_SECONDS,
    timeout=60 * 10,
    volumes={"/root/.cache/huggingface": hf_cache, "/root/.cache/vllm": vllm_cache},
    secrets=[modal.Secret.from_name("civic-kalki-llm")],
)
@modal.concurrent(max_inputs=16)
@modal.web_server(port=PORT, startup_timeout=60 * 10)
def serve():
    # Every request must carry the key; an open endpoint would let anyone spend
    # the credits.
    subprocess.Popen(
        [
            "vllm", "serve", MODEL,
            "--served-model-name", SERVED_NAME,
            "--host", "0.0.0.0",
            "--port", str(PORT),
            "--api-key", os.environ["LLM_API_KEY"],
            "--max-model-len", "8192",
            "--enable-prefix-caching",
        ]
    )
