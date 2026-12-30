// Haozi Money Helper — Phase 2C (D16): Read-Only Sanitized Projection Broker
// Target Membership: HaoziMoneyHelper (Main App) & HaoziWidgetExtension
import Foundation

public struct HaoziProjectionSnapshot: Codable, Sendable {
    public let owner: String
    public let audience: String
    public let privacyRev: Int
    public let sourceRev: Int
    public let observedAtMs: Int64
    public let validUntilMs: Int64
    public let strategySpecVersion: String
    public let strategySpecHash: String
    public let summaryTitle: String
    public let summaryValue: String
    public let readOnly: Bool
}

public final class HaoziProjectionBroker {
    private let suiteName: String
    private let lock = NSLock()
    private let ownerKey = "hz_v329_proj_active_owner"

    public init(suiteName: String = "group.com.haozi.moneyhelper") {
        self.suiteName = suiteName
    }

    private func defaults() -> UserDefaults {
        return UserDefaults(suiteName: suiteName) ?? .standard
    }

    /// Publishes a sanitized read-only snapshot. Automatically revokes all projections on account switch.
    public func publish(_ snapshot: HaoziProjectionSnapshot) {
        lock.lock()
        defer { lock.unlock() }
        let ud = defaults()
        if let prevOwner = ud.string(forKey: ownerKey), prevOwner != snapshot.owner {
            revokeAllLocked(ud)
        }
        ud.set(snapshot.owner, forKey: ownerKey)
        if let data = try? JSONEncoder().encode(snapshot) {
            ud.set(data, forKey: "hz_v329_proj_snap_\(snapshot.audience)")
        }
    }

    /// Immediately revokes all widget / Live Activity projections (e.g. on logout or account switch).
    public func revokeAll() {
        lock.lock()
        defer { lock.unlock() }
        revokeAllLocked(defaults())
    }

    private func revokeAllLocked(_ ud: UserDefaults) {
        for key in ud.dictionaryRepresentation().keys where key.hasPrefix("hz_v329_proj_snap_") {
            ud.removeObject(forKey: key)
        }
        ud.removeObject(forKey: ownerKey)
    }

    /// Read-only widget accessor: verifies owner match and returns staleness flag when expired.
    /// Extensions NEVER gain write access to main account ledgers.
    public func readForExtension(expectedOwner: String, audience: String, nowMs: Int64) -> (snapshot: HaoziProjectionSnapshot?, isStale: Bool) {
        lock.lock()
        defer { lock.unlock() }
        let ud = defaults()
        guard let data = ud.data(forKey: "hz_v329_proj_snap_\(audience)"),
              let snap = try? JSONDecoder().decode(HaoziProjectionSnapshot.self, from: data),
              snap.owner == expectedOwner,
              snap.readOnly else {
            return (nil, true)
        }
        let stale = nowMs >= snap.validUntilMs
        return (snap, stale)
    }
}
