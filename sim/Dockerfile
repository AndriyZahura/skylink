# ArduPilot Copter SITL (software in the loop) for skylink.
# Builds only the copter SITL binary. No MAVProxy: the bridge talks to the copters directly.
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

# Build tools only (not ArduPilot's full install-prereqs script, which pulls GUI tools we don't need).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      git ca-certificates g++ make python3 python3-pip python3-dev python-is-python3 \
 && rm -rf /var/lib/apt/lists/*

# Python modules the waf build uses to generate MAVLink and DroneCAN code.
RUN pip3 install --no-cache-dir empy==3.3.4 future pexpect dronecan lxml

# Pinned release. Shallow clone; waf fetches only the submodules SITL needs.
ARG ARDUPILOT_TAG=Copter-4.7.3
RUN git clone --depth 1 --branch ${ARDUPILOT_TAG} https://github.com/ArduPilot/ardupilot.git /ardupilot

WORKDIR /ardupilot
# Fetch only the submodules the SITL build uses (skips ChibiOS and other board/test code).
RUN git submodule update --init --recursive --depth 1 \
      modules/waf modules/mavlink modules/lwip modules/littlefs \
      modules/DroneCAN/DSDL modules/DroneCAN/pydronecan \
      modules/DroneCAN/dronecan_dsdlc modules/DroneCAN/libcanard \
      modules/Micro-XRCE-DDS-Client modules/Micro-CDR
RUN ./waf configure --board sitl \
 && ./waf copter

# Fleet runner: starts FLEET_SIZE copters (see run-fleet.sh).
COPY run-fleet.sh /usr/local/bin/run-fleet.sh
COPY low-battery.parm /usr/local/share/skylink/low-battery.parm
EXPOSE 5760 5770 5780 5790 5800
CMD ["run-fleet.sh"]
