FROM python:3.11-slim-bookworm
RUN pip install --no-cache-dir --only-binary :all: lgpio==0.2.2.0
COPY gpio_relay_agent.py /app/gpio_relay_agent.py
CMD ["python3", "/app/gpio_relay_agent.py", "--serve"]
