using System.Text;
using System.Text.Json.Nodes;
using ThreeRT;

// The real Windows parser and commit path, without WinUI or the network.
static class PackageTest
{
    static void Expect(bool ok)
    {
        if (!ok) throw new Exception("Unexpected package compatibility result");
    }

    public static void Run()
    {
        var copy = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".files.json");
        var sha = new string('a', 64);
        var other = new string('b', 64);
        var plan = new JsonObject
        {
            ["format"] = 1, ["entry"] = "game.js", ["renderer"] = "hybrid",
            ["modules"] = new JsonObject { ["game.js"] = new JsonObject { ["sha256"] = sha } },
            ["files"] = new JsonObject { ["game.js"] = new JsonObject { ["sha256"] = sha, ["bytes"] = 1 } },
            ["hybrid"] = new JsonObject { ["quality"] = "performance" },
        };
        byte[] Data(JsonNode node) => Encoding.UTF8.GetBytes(node.ToJsonString());
        var original = Data(plan);
        void Reject(JsonObject candidate, string reason)
        {
            try
            {
                PackageFiles.Parse(Data(candidate)).Commit(copy, digest => digest == sha);
                throw new Exception("Accepted invalid package");
            }
            catch (Failure error) { Expect(error.Message.Contains(reason)); }
            Expect(File.ReadAllBytes(copy).SequenceEqual(original));
        }
        try
        {
            var old = PackageFiles.Parse(original);
            Expect(J.S(old.Hybrid?["quality"]) == "performance" && old.HybridV2 == null);
            old.Commit(copy, digest => digest == sha);
            Reject(new JsonObject { ["format"] = 2 }, "newer ThreeRT");
            var fractional = (JsonObject)plan.DeepClone();
            fractional["format"] = 1.5;
            Reject(fractional, "newer ThreeRT");
            var requirements = (JsonObject)plan.DeepClone();
            requirements["renderer"] = true;
            Reject(requirements, "newer ThreeRT");
            requirements["renderer"] = "future";
            Reject(requirements, "newer ThreeRT");
            var broken = (JsonObject)plan.DeepClone();
            broken["modules"]!["game.js"]!["sha256"] = other;
            Reject(broken, "matching plan");
            var incomplete = (JsonObject)plan.DeepClone();
            incomplete["files"]!["new.bin"] = new JsonObject { ["sha256"] = other, ["bytes"] = 12 };
            Reject(incomplete, "did not arrive");
            plan["hybrid"] = new JsonObject { ["reflectionSamples"] = 0 };
            plan["hybridV2"] = new JsonObject { ["targetFps"] = 60 };
            plan["newer"] = true;
            var newer = PackageFiles.Parse(Data(plan));
            Expect(J.I(newer.Hybrid?["reflectionSamples"]) == 0 && J.I(newer.HybridV2?["targetFps"]) == 60);
            newer.Commit(copy, digest => digest == sha);
            Expect(File.ReadAllBytes(copy).SequenceEqual(Data(plan)));
            Console.WriteLine("Package compatibility and offline update tests passed");
        }
        finally { File.Delete(copy); }
    }
}
