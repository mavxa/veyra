// Linux packet and socket diagnostics. Never retain packet data or endpoint addresses.
use std::{
    fs,
    net::{IpAddr, SocketAddr},
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
};

pub type Pair = (SocketAddr, SocketAddr);

fn socket(domain: i32, kind: i32, protocol: i32) -> Option<OwnedFd> {
    // SAFETY: the returned descriptor is fresh and owned only by this wrapper.
    let fd = unsafe { libc::socket(domain, kind | libc::SOCK_CLOEXEC, protocol) };
    (fd >= 0).then(|| unsafe { OwnedFd::from_raw_fd(fd) })
}

// SOCK_DGRAM starts at the IP header. Only outgoing SYN without ACK, standard
// IPv4 headers or plain IPv6/TCP. Skip options/extensions we cannot interpret.
// Truncate at the destination port. Even TCP Fast Open data stays in kernel.
pub fn monitor() -> Option<OwnedFd> {
    let fd = socket(libc::AF_PACKET, libc::SOCK_DGRAM, 0)?;
    let mut filter = [
        (0x20, 0, 0, 0xffff_f004u32), // SKF_AD_PKTTYPE
        (0x15, 0, 16, 4),             // PACKET_OUTGOING
        (0x30, 0, 0, 0),
        (0x15, 0, 7, 0x45),
        (0x30, 0, 0, 9),
        (0x15, 0, 12, 6),
        (0x28, 0, 0, 6),
        (0x45, 10, 0, 0x3fff),
        (0x30, 0, 0, 33),
        (0x54, 0, 0, 0x12),
        (0x15, 8, 7, 2),
        (0x54, 0, 0, 0xf0),
        (0x15, 0, 5, 0x60),
        (0x30, 0, 0, 6),
        (0x15, 0, 3, 6),
        (0x30, 0, 0, 53),
        (0x54, 0, 0, 0x12),
        (0x15, 2, 0, 2),
        (0x06, 0, 0, 0),
        (0x06, 0, 0, 24),
        (0x06, 0, 0, 44),
    ]
    .map(|(code, jt, jf, k)| libc::sock_filter { code, jt, jf, k });
    let program = libc::sock_fprog {
        len: filter.len() as _,
        filter: filter.as_mut_ptr(),
    };
    // SAFETY: the kernel copies the initialized filter while both arrays live.
    // sockaddr_ll has only integer fields, with zero denoting all interfaces.
    unsafe {
        if libc::setsockopt(
            fd.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_ATTACH_FILTER,
            (&raw const program).cast(),
            size_of_val(&program) as _,
        ) != 0
        {
            return None;
        }
        let mut address: libc::sockaddr_ll = std::mem::zeroed();
        address.sll_family = libc::AF_PACKET as _;
        address.sll_protocol = (libc::ETH_P_ALL as u16).to_be();
        (libc::bind(
            fd.as_raw_fd(),
            (&raw const address).cast(),
            size_of_val(&address) as _,
        ) == 0)
            .then_some(fd)
    }
}

pub fn observe(fd: OwnedFd, mut seen: impl FnMut(Pair, String)) {
    let mut bytes = [0u8; 44];
    loop {
        // SAFETY: recvfrom writes at most the lengths passed below. The name
        // buffer has IF_NAMESIZE bytes and is read only on successful lookup.
        let (n, addr) = unsafe {
            let mut addr: libc::sockaddr_ll = std::mem::zeroed();
            let mut len = size_of_val(&addr) as libc::socklen_t;
            let n = libc::recvfrom(
                fd.as_raw_fd(),
                bytes.as_mut_ptr().cast(),
                bytes.len(),
                0,
                (&raw mut addr).cast(),
                &mut len,
            );
            (n, addr)
        };
        if n < 0 {
            break;
        }
        let (start, size, protocol) = match n {
            24 => (12, 4, 0x0800u16),
            44 => (8, 16, 0x86dd),
            _ => continue,
        };
        if addr.sll_protocol != protocol.to_be() || addr.sll_pkttype != 4 {
            continue;
        }
        let port = start + 2 * size;
        let mut name = [0u8; libc::IF_NAMESIZE];
        // SAFETY: name has space for the full kernel interface name and NUL.
        if unsafe { libc::if_indextoname(addr.sll_ifindex as _, name.as_mut_ptr().cast()) }
            .is_null()
        {
            continue;
        }
        let Ok(device) = std::str::from_utf8(&name) else {
            continue;
        };
        let device = device.trim_end_matches('\0');
        if !device.is_empty()
            && device
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            seen(pair(&bytes[start..], size, &bytes[port..]), device.into());
        }
    }
}

fn pair(ips: &[u8], size: usize, ports: &[u8]) -> Pair {
    let endpoint = |i: usize| {
        let ip = if size == 4 {
            IpAddr::from(<[u8; 4]>::try_from(&ips[i * size..][..4]).unwrap())
        } else {
            IpAddr::from(<[u8; 16]>::try_from(&ips[i * size..][..16]).unwrap())
        };
        SocketAddr::new(ip, u16::from_be_bytes([ports[i * 2], ports[i * 2 + 1]]))
    };
    (endpoint(0), endpoint(1))
}

// Linux UAPI: nlmsghdr + inet_diag_req_v2. Single exact lookup on open,
// then on explicit reset look up the kernel cookie again before SOCK_DESTROY.
const QUERY: u16 = 20;
const DESTROY: u16 = 21;
type Id = [u8; 48];
fn request(kind: u16, family: u8, id: Option<Id>) -> Option<OwnedFd> {
    let fd = socket(libc::AF_NETLINK, libc::SOCK_DGRAM, libc::NETLINK_SOCK_DIAG)?;
    let mut msg = [0u8; 72];
    msg[..4].copy_from_slice(&72u32.to_ne_bytes());
    msg[4..6].copy_from_slice(&kind.to_ne_bytes());
    let flags = if id.is_none() {
        0x301u16
    } else if kind == DESTROY {
        5
    } else {
        1
    };
    msg[6..8].copy_from_slice(&flags.to_ne_bytes());
    msg[8..12].copy_from_slice(&1u32.to_ne_bytes());
    msg[16] = family;
    msg[17] = libc::IPPROTO_TCP as _;
    msg[20..24].copy_from_slice(&2u32.to_ne_bytes()); // TCP_ESTABLISHED
    if let Some(id) = id {
        msg[24..].copy_from_slice(&id);
    }
    // SAFETY: send a fixed, initialized byte array to the kernel peer.
    let sent = unsafe { libc::send(fd.as_raw_fd(), msg.as_ptr().cast(), msg.len(), 0) };
    (sent == msg.len() as isize).then_some(fd)
}

fn recv(fd: &OwnedFd, buf: &mut [u8]) -> Option<usize> {
    let mut poll = libc::pollfd {
        fd: fd.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: one valid poll descriptor, recv bounded by the output slice.
    let n = unsafe {
        if libc::poll(&mut poll, 1, 40) != 1 {
            return None;
        }
        libc::recv(poll.fd, buf.as_mut_ptr().cast(), buf.len(), libc::MSG_TRUNC)
    };
    (n >= 16 && n as usize <= buf.len()).then_some(n as usize)
}
fn kind(b: &[u8]) -> u16 {
    u16::from_ne_bytes([b[4], b[5]])
}

#[derive(Clone, Copy)]
pub struct Socket {
    family: u8,
    cookie: [u8; 8],
    inode: u32,
}
impl Socket {
    pub fn identify((local, remote): Pair, ifindex: u32) -> Option<Self> {
        let mut id = [0u8; 48];
        let family = if local.is_ipv4() {
            libc::AF_INET
        } else {
            libc::AF_INET6
        } as u8;
        for (i, addr) in [local, remote].into_iter().enumerate() {
            id[i * 2..][..2].copy_from_slice(&addr.port().to_be_bytes());
            let slot = &mut id[4 + i * 16..];
            match addr.ip() {
                IpAddr::V4(ip) => slot[..4].copy_from_slice(&ip.octets()),
                IpAddr::V6(ip) => slot[..16].copy_from_slice(&ip.octets()),
            }
        }
        id[36..40].copy_from_slice(&ifindex.to_ne_bytes());
        id[40..].fill(255);
        let fd = request(QUERY, family, Some(id))?;
        let mut b = [0u8; 1024];
        if recv(&fd, &mut b)? < 88 || kind(&b) != QUERY || b[17] != 1 || b[20..56] != id[..36] {
            return None;
        }
        let cookie = b[60..68].try_into().ok()?;
        let inode = u32::from_ne_bytes(b[84..88].try_into().ok()?);
        (inode != 0 && cookie != [255; 8]).then_some(Self {
            family,
            cookie,
            inode,
        })
    }

    pub fn reset(self, pid: u32) -> Option<()> {
        let fd = request(QUERY, self.family, None)?;
        let mut buf = [0u8; 32768];
        for _ in 0..64 {
            let n = recv(&fd, &mut buf)?;
            let mut b = &buf[..n];
            while b.len() >= 16 {
                let len = u32::from_ne_bytes(b[..4].try_into().ok()?) as usize;
                if len < 88 || len > b.len() || kind(b) != QUERY {
                    return None;
                }
                if b[16] == self.family
                    && b[17] == 1
                    && b[60..68] == self.cookie
                    && b[84..88] == self.inode.to_ne_bytes()
                {
                    let target = format!("socket:[{}]", self.inode);
                    if !fs::read_dir(format!("/proc/{pid}/fd"))
                        .ok()?
                        .flatten()
                        .any(|f| {
                            fs::read_link(f.path())
                                .is_ok_and(|p| p == std::path::Path::new(&target))
                        })
                    {
                        return None;
                    }
                    // Kernel rechecks both the tuple and cookie atomically.
                    let destroy = request(DESTROY, self.family, Some(b[20..68].try_into().ok()?))?;
                    let mut ack = [0u8; 512];
                    return (recv(&destroy, &mut ack)? >= 20
                        && kind(&ack) == 2
                        && ack[16..20] == [0; 4])
                        .then_some(());
                }
                b = b.get(len.next_multiple_of(4)..)?;
            }
        }
        None
    }
}
