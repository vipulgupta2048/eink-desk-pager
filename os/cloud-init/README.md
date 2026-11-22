# Setting up the Pi without Raspberry Pi Imager

Raspberry Pi OS Lite (Trixie) sets itself up on first boot with
[cloud-init](https://www.raspberrypi.com/news/cloud-init-on-raspberry-pi-os/)
([full docs](https://docs.cloud-init.io/en/latest/)). It reads two files from
the small FAT partition on the card, the one your laptop mounts as **bootfs**:

- `user-data`: hostname, the `pager` user, your SSH key, timezone, SPI, and a
  first-boot run of `scripts/install.sh`
- `network-config`: your Wi-Fi name, password and country, in
  [Netplan](https://netplan.readthedocs.io/en/stable/) format

**Using Raspberry Pi Imager?** Skip all of this. Its
[OS customisation](https://www.raspberrypi.com/documentation/computers/getting-started.html#customisation)
screen writes these same two files for you. Set the hostname to `pager`, then
SSH in and run the installer yourself ([read it first](../../scripts/install.sh)):

```sh
curl -fsSL https://raw.githubusercontent.com/vipulgupta2048/eink-desk-pager/main/scripts/install.sh | bash
```

## With balenaEtcher (or `dd`)

1. Flash Raspberry Pi OS Lite (64-bit) to the card with
   [balenaEtcher](https://etcher.balena.io/).
2. Unplug and replug the card so **bootfs** mounts.
3. Open `user-data` and `network-config` from this folder and replace every
   `CHANGE_ME`: your SSH public key
   ([no key yet?](https://www.raspberrypi.com/documentation/computers/remote-access.html#generate-new-ssh-keypair)),
   timezone, Wi-Fi name, password and country code. Your edited copies hold
   your Wi-Fi password, so don't commit or share them.
4. Copy both onto **bootfs**, overwriting the files already there. Leave
   `meta-data` alone.
5. Eject, put the card in the Pi and power it up.

The first boot takes a while on a Zero 2 W (10 to 15 minutes is normal). It
reboots once early on to turn SPI on, then updates apt and installs Node and
the pager. Leave it powered until `pager.local` answers (or
[find its IP address](https://www.raspberrypi.com/documentation/computers/remote-access.html#ip-address)),
then:

```sh
ssh pager@pager.local
deskpager doctor
```

The installer made a token for you. It's in `~/.config/deskpager/config.json`
(and in `/var/log/cloud-init-output.log`). Open
`http://pager.local:8080/?token=<your token>` to see what the screen shows.

cloud-init only reads these files on the very first boot. If you got
something wrong, it's quickest to reflash and start over.

## DietPi

DietPi doesn't use cloud-init. It has its own files on the boot partition:
`dietpi.txt` and `dietpi-wifi.txt`
([DietPi's guide](https://dietpi.com/docs/usage/#how-to-do-an-automatic-base-installation-at-first-boot-dietpi-automation)).
Set these in `dietpi.txt`:

```ini
AUTO_SETUP_NET_HOSTNAME=pager
AUTO_SETUP_NET_WIFI_ENABLED=1
AUTO_SETUP_NET_WIFI_COUNTRY_CODE=US
AUTO_SETUP_TIMEZONE=Europe/London
AUTO_SETUP_GLOBAL_PASSWORD=pick-something-better
```

and your network in `dietpi-wifi.txt`:

```sh
aWIFI_SSID[0]='your network'
aWIFI_KEY[0]='your password'
```

DietPi doesn't turn SPI on by default. Either run `dietpi-config` and enable
SPI under Advanced Options, or add this line to `config.txt` on the boot
partition before the first boot:

```
dtparam=spi=on
```

Then log in and run the installer as above. It also installs `pinctrl` (from
`raspi-utils-core`) if it's missing, which DietPi doesn't ship.
