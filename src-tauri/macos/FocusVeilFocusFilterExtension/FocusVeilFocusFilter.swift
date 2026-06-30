import AppIntents
import Foundation

let focusVeilAppGroupId = "group.dev.focusveil.desktop"
let focusVeilProfilesFile = "FocusVeilFocusProfiles.json"
let focusVeilStateFile = "FocusVeilFocusFilterState.json"

struct FocusVeilProfileRecord: Codable, Hashable {
    let id: String
    let name: String
    let macosFocusName: String?
    let color: String
    let enabled: Bool
}

struct FocusVeilProfileCatalog: Codable {
    let appGroupId: String?
    let updatedAt: Int?
    let profiles: [FocusVeilProfileRecord]
}

struct FocusVeilFilterState: Codable {
    let enabled: Bool
    let profileId: String?
    let profileName: String?
    let updatedAt: Int
    let source: String
}

enum FocusVeilFocusStore {
    static func containerURL() -> URL {
        if let appGroupURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: focusVeilAppGroupId) {
            return appGroupURL
        }

        return FileManager.default
            .homeDirectoryForCurrentUser
            .appendingPathComponent("Library")
            .appendingPathComponent("Group Containers")
            .appendingPathComponent(focusVeilAppGroupId)
    }

    static func profiles() -> [FocusVeilProfileRecord] {
        let url = containerURL().appendingPathComponent(focusVeilProfilesFile)
        guard
            let data = try? Data(contentsOf: url),
            let catalog = try? JSONDecoder().decode(FocusVeilProfileCatalog.self, from: data)
        else {
            return [
                FocusVeilProfileRecord(id: "deep-work", name: "Deep Work", macosFocusName: "Work", color: "#f4f4f5", enabled: true),
                FocusVeilProfileRecord(id: "study", name: "Study", macosFocusName: "Study", color: "#a1a1aa", enabled: true),
                FocusVeilProfileRecord(id: "personal", name: "Personal", macosFocusName: "Personal", color: "#71717a", enabled: true)
            ]
        }

        return catalog.profiles.filter(\.enabled)
    }

    static func write(profile: FocusVeilProfileRecord?) throws {
        let url = containerURL().appendingPathComponent(focusVeilStateFile)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)

        let state = FocusVeilFilterState(
            enabled: profile != nil,
            profileId: profile?.id,
            profileName: profile?.name,
            updatedAt: Int(Date().timeIntervalSince1970),
            source: "apple-focus-filter"
        )
        let data = try JSONEncoder().encode(state)
        try data.write(to: url, options: .atomic)
    }
}

@available(macOS 13.0, *)
struct FocusVeilProfileEntity: AppEntity {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "FocusVeil Profile")
    static var defaultQuery = FocusVeilProfileQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)")
    }
}

@available(macOS 13.0, *)
struct FocusVeilProfileQuery: EntityQuery {
    func entities(for identifiers: [FocusVeilProfileEntity.ID]) async throws -> [FocusVeilProfileEntity] {
        FocusVeilFocusStore.profiles()
            .filter { identifiers.contains($0.id) }
            .map { FocusVeilProfileEntity(id: $0.id, name: $0.name) }
    }

    func suggestedEntities() async throws -> [FocusVeilProfileEntity] {
        FocusVeilFocusStore.profiles().map { FocusVeilProfileEntity(id: $0.id, name: $0.name) }
    }
}

@available(macOS 13.0, *)
struct FocusVeilFocusFilterIntent: SetFocusFilterIntent {
    static var title: LocalizedStringResource = "FocusVeil"
    static var description = IntentDescription("Apply a FocusVeil profile when this Apple Focus is active.")

    @Parameter(title: "Profile")
    var profile: FocusVeilProfileEntity?

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(profile?.name ?? "FocusVeil")")
    }

    func perform() async throws -> some IntentResult {
        let record = FocusVeilFocusStore.profiles().first { $0.id == profile?.id }
        try FocusVeilFocusStore.write(profile: record)
        return .result()
    }
}

@available(macOS 13.0, *)
@main
struct FocusVeilFocusFilterExtension: AppIntentsExtension {
}
