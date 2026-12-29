-- Included by install_resolve.py. Keep the editing operations inside Resolve.
local function manageCompound()
    local tag = "tachie-motion/fold-v1/"
    local function check(condition, message)
        if not condition then error(message, 0) end
        return condition
    end
    local function active()
        local open = resolve:GetProjectManager():GetCurrentProject()
        local current = open and open:GetCurrentTimeline()
        check(current and current:GetUniqueId() == timeline:GetUniqueId(),
              "タイムラインが切り替わりました。")
    end
    local function tracks(source, consume)
        for _, kind in ipairs({"video", "audio"}) do
            for n = 1, source:GetTrackCount(kind) do
                check(not source:GetIsTrackLocked(kind, n), "トラックのロックを解除してください。")
                for _, item in ipairs(source:GetItemListInTrack(kind, n) or {}) do
                    consume(kind, n, item)
                end
            end
        end
    end

    -- Compare the actual placements, independent of the new timeline-item IDs
    -- assigned when Resolve builds a compound or decomposes it again.
    local function snapshot(source)
        local plan = {items={}, clips={}, movies={}}
        local records, seen = {}, {}
        tracks(source, function(kind, n, item)
            local clip = check(item:GetMediaPoolItem(), "素材のない項目を含むため処理できません。")
            local path = clip:GetClipProperty("File Path")
            local dir = folder(clip)
            check(dir or (kind == "audio" and type(path) == "string" and path:lower():match("%.wav$")),
                  "連携用の映像と音声だけのタイムラインを開いてください。")
            if dir then
                check(not plan.dir or plan.dir == dir, "複数の作品が混在しています。")
                plan.dir = dir
            end
            local id = check(clip:GetUniqueId(), "素材を識別できません。")
            if not seen[id] then
                seen[id] = true
                table.insert(plan.clips, clip)
                if dir then table.insert(plan.movies, clip) end
            end
            table.insert(plan.items, item)
            local start = item:GetStart(true)
            local finish = item:GetEnd(true)
            plan.start = math.min(plan.start or start, start)
            plan.finish = math.max(plan.finish or finish, finish)
            table.insert(records, {kind, n, id, start, finish, item:GetLeftOffset(true)})
        end)
        check(plan.dir and plan.start, "連携用のMOVがありません。")
        local parts = {}
        for _, row in ipairs(records) do
            table.insert(parts, string.format("%s%d:%s:%.6f:%.6f:%.6f", row[1], row[2], row[3],
                         row[4]-plan.start, row[5]-plan.start, row[6]))
        end
        plan.layout = table.concat(parts, "|")
        return plan
    end

    local function wrapper()
        local video, audio
        tracks(timeline, function(kind, n, item)
            check(n == 1, "展開先に別のクリップがあります。")
            if kind == "video" then
                check(not video, "展開先の映像トラックが空いていません。")
                video = item
            else
                check(not audio, "展開先の音声トラックが空いていません。")
                audio = item
            end
        end)
        check(video and audio and video:GetCompoundClip(), "複合クリップが見つかりません。")
        local links = video:GetLinkedItems() or {}
        check(#links == 1 and links[1]:GetUniqueId() == audio:GetUniqueId() and
              audio:GetMediaPoolItem():GetUniqueId() == video:GetMediaPoolItem():GetUniqueId(),
              "映像と音声のリンクが変更されています。")
        for _, item in ipairs({video,audio}) do
            check(item:GetStart(true) == video:GetStart(true) and item:GetEnd(true) == video:GetEnd(true)
                  and item:GetLeftOffset(true) == 0 and item:GetRightOffset(true) == 0,
                  "収納クリップのトリムを元に戻してください。")
        end
        return video, audio
    end

    local function marker(video)
        return tag .. timeline:GetUniqueId() .. "/" .. video:GetUniqueId()
    end

    local function folded()
        active()
        local video = wrapper()
        local point = (video:GetMarkers() or {})[0]
        check(point and point.customData == marker(video), "このタイムラインで収納したクリップを確認できません。")
        local plan = snapshot(video:GetCompoundClip())
        check(plan.finish - plan.start == video:GetEnd(true) - video:GetStart(true),
              "収納時とクリップの長さが異なります。")
        return video, plan
    end

    local function expand(plan)
        local video, now = folded()
        check(plan.layout == now.layout, "復元中に配置が変わりました。")
        local start = video:GetStart(true)
        check(video:DecomposeInPlace(true), "複合クリップを展開できませんでした。")
        local after = snapshot(timeline)
        check(after.start == start and after.layout == plan.layout, "展開後の配置が異なります。取り消して確認してください。")
    end

    -- A request has a private, single-use reply. No command text or media
    -- paths are read from the reply. The Mac only creates empty directories.
    local storage = resolve:GetMediaStorage()
    local fps = tonumber(timeline:GetSetting("timelineFrameRate"))
    check(fps == 24 or fps == 30 or fps == 60, "24・30・60 fps に対応しています。")
    local token = string.format("%d-%d-%d", fps, os.time(), math.random(100000000,999999999))
    local function request(stage, plan)
        local stem = stage .. "-" .. token
        for _, dir in ipairs(storage:GetSubFolderList(inbox) or {}) do
            if dir:find("/" .. stem .. "-", 1, true) then
                print("tachie-motion: 前の応答が残っています。もう一度実行してください。")
                return false
            end
        end
        if not pool:ExportMetadata(inbox .. "/" .. stem .. ".csv", plan.clips) then
            print("tachie-motion: 素材一覧を出力できません。メニューを再インストールしてください。")
            return false
        end
        local limit = os.time() + 10
        local lastPulse = -1
        local prefix = stem .. "-live"
        repeat
            bmd.wait(0.25)
            for _, dir in ipairs(storage:GetSubFolderList(inbox) or {}) do
                local name = dir:match("([^/]+)/?$")
                if name == stem .. "-failed" then return false end
                if name == stem .. "-ok" then return true end
                local pulse = name == stem .. "-busy" and 0
                if name:sub(1, #prefix) == prefix then pulse = tonumber(name:sub(#prefix+1)) end
                if pulse and pulse > lastPulse then
                    lastPulse, limit = pulse, os.time() + 60
                end
            end
        until os.time() >= limit
        print("tachie-motion: 応答待ちが終了しました。start.command と処理状況を確認してください。")
        return nil
    end

    if action == "archive" then
        local before = snapshot(timeline)
        if not request("fold", before) then return end
        active()
        local current = snapshot(timeline)
        check(before.start == current.start and before.layout == current.layout, "確認中に配置が変わりました。")
        local title = "【tachie-motion】" .. before.dir:match("([^/]+)$")
        -- Resolve 21.2.2 can return nil even when the operation succeeded.
        timeline:CreateCompoundClip(current.items, {name=title, startTimecode="00:00:00:00"})
        local video, audio = wrapper()
        -- Color only the two linked timeline items, preserving the source colors.
        local color = "Teal"
        video:SetClipColor(color)
        audio:SetClipColor(color)
        if video:GetClipColor() ~= color or audio:GetClipColor() ~= color then
            video:DecomposeInPlace(true)
            error("収納クリップに色を設定できません。MOVはそのままです。", 0)
        end
        local ok = video:AddMarker(0, "Cyan", "tachie-motion", "04 復元", 1, marker(video))
        local child = snapshot(video:GetCompoundClip())
        if not ok or video:GetStart(true) ~= before.start or child.layout ~= before.layout then
            video:DecomposeInPlace(true)
            error("収納時の配置を確認できません。MOVはそのままです。", 0)
        end
        folded()
        local committed = request("commit", child)
        if committed == false then expand(before) end
        if committed then print("tachie-motion: 収納しました。Resolve プロジェクトを保存してください。") end
    else
        local _, plan = folded()
        if not request("expand", plan) then return end
        active()
        check(pool:RelinkClips(plan.movies, plan.dir), "再リンクできません。収納状態を維持しました。")
        expand(plan)
        print("tachie-motion: 再リンクして元のトラックに展開しました。")
    end
end

if action == "archive" or action == "restore" then
    local first = (timeline:GetItemListInTrack("video", 1) or {})[1]
    if action == "archive" or (first and first:GetCompoundClip()) then
        local ok, reason = pcall(manageCompound)
        if not ok then print("tachie-motion: " .. tostring(reason)) end
        return
    end
end
