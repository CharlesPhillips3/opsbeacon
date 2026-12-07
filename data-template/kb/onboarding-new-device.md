# Adding a new device

The quickest way is **Devices → Add device** in the console: pick the client and the
operating system, and it builds the exact install command for you.

1. **Make an agent token** (one per device is safest). The *Add device* screen has a button that
   opens GitHub with the right permissions already ticked — just choose this data repo under
   *Repository access → Only select repositories* and press *Generate token*.
2. **Run the install command** the console gives you:
   - **Windows:** right-click Start → *Terminal (Admin)*, paste, Enter.
   - **Raspberry Pi / Linux:** paste into a terminal (it uses `sudo`).
3. The device appears under **Devices** within about 5 minutes.

Tick **Allow scripts** only on devices you want to run library scripts on. Monitoring
thresholds, watched services and network checks are managed centrally from the device's
**Settings** tab — no need to touch the device again.
