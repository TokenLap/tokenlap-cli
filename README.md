# TokenLap CLI

Run the TokenLap llama-bench suite on your hardware and send the results to the community review queue. The CLI needs Node.js 22.18 or newer. To run a benchmark, install llama.cpp and put its `llama-bench` binary on your PATH, or pass its path with `--llama-bench`.

```sh
npm install -g tokenlap
tokenlap --version
tokenlap hardware --platform apple
```

## Run and submit

Sign in to [your TokenLap account](https://tokenlap.ai/account#cli), create a CLI submission token, and paste it into the hidden login prompt. Tokens expire after 30 days and can be replaced or revoked on your account page.

```sh
tokenlap login
tokenlap benchmark --model /path/to/Qwen4-35B-A3B-Q4_K_M.gguf \
  --submit --hardware m3-ultra --contributor "Your name" --consent
```

Replace the model path, hardware ID and contributor name. The command measures five 512-token decode repetitions and saves `tokenlap-benchmark.json`. Use `--output` to choose a different file. Omit the submission options to benchmark locally.

## Submit a report you already have

```sh
tokenlap submit tokenlap-benchmark.json \
  --hardware m3-ultra --contributor "Your name" --consent
```

`--consent` allows TokenLap to publish the contributor name, hardware and result after approval. Uploads contain the catalog hardware ID, contributor name, benchmark build and timing fields. Local file paths are removed from the upload. Check the receipt on [your account page](https://tokenlap.ai/account). Repeating the same submission returns the same receipt.

`tokenlap detect` reports local hardware without making a network request. `tokenlap logout` removes the token saved on this machine.
